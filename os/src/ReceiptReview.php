<?php
declare(strict_types=1);
namespace BesharOs;

use PDO;
require_once __DIR__.'/ReceiptEvidence.php';

final class ReceiptReview
{
    public function __construct(public readonly PDO $db, public readonly TokenSeal $seal) {}

    public static function installed(PDO $db): bool
    {
        return (int)$db->query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('receipt_settings','receipt_routes','payment_receipts','receipt_notices')")->fetchColumn()===4;
    }

    public function query(string $sql,array $params=[]): \PDOStatement
    {
        $q=$this->db->prepare($sql); $q->execute($params); return $q;
    }

    public function settings(int $business): array
    {
        return $this->query('SELECT * FROM receipt_settings WHERE business_id=?',[$business])->fetch(PDO::FETCH_ASSOC) ?: [];
    }

    public function authorize(array $actor): void
    {
        PlatformAccess::assertBusinessActive($this->db,$actor['business_id']);
        if ($actor['role']==='owner' && $actor['user_id']===$actor['owner_user_id']) { return; }
        if ($actor['role']==='admin' && (int)($this->settings($actor['business_id'])['reviewer_id'] ?? 0)===$actor['user_id']) { return; }
        throw new AuthException('Akses khusus untuk pemilik atau admin bayaran kedai.',403);
    }

    public function configure(array $actor,bool $enabled,int $reviewer): void
    {
        if ($actor['role']!=='owner' || $actor['user_id']!==$actor['owner_user_id']) { throw new AuthException('Akses pemilik diperlukan.',403); }
        $this->authorize($actor);
        $member=Membership::require($this->db,$reviewer,$actor['business_id']);
        if (!in_array($member['role'],['admin','owner'],true)) { throw new AuthException('Pilih pemilik atau admin kedai.',400); }
        $this->query('INSERT INTO receipt_settings (business_id,reviewer_id,enabled,changed_at) VALUES (?,?,?,UTC_TIMESTAMP())
            ON DUPLICATE KEY UPDATE reviewer_id=VALUES(reviewer_id), enabled=VALUES(enabled),changed_at=UTC_TIMESTAMP()',[$actor['business_id'],$reviewer,(int)$enabled]);
        $this->query('DELETE FROM receipt_routes WHERE business_id=? AND user_id NOT IN (?,?)',[$actor['business_id'],$actor['owner_user_id'],$reviewer]);
        if (!$enabled) {
            $this->query("UPDATE receipt_notices SET state='cancelled',changed_at=UTC_TIMESTAMP() WHERE business_id=? AND state IN ('pending','template_pending','no_recipient','unavailable','failed')",[$actor['business_id']]);
        }
    }

    public function pair(array $actor,int $conn,string $phone,bool $daily): string
    {
        $this->authorize($actor);
        $phone=preg_replace('/[\s()+-]/','',$phone);
        $c=$this->query("SELECT display_phone FROM whatsapp_connections WHERE id=? AND business_id=? AND disconnected_at IS NULL AND token_state='verified'",[$conn,$actor['business_id']])->fetch();
        if (!$c || !preg_match('/^[1-9]\d{6,14}$/D',$phone) || $phone===preg_replace('/\D/','',(string)$c['display_phone'])) {
            throw new AuthException('Gunakan nombor penerima yang berasingan dan kod negara.',400);
        }
        $this->query('DELETE FROM receipt_routes WHERE business_id=? AND user_id=?',[$actor['business_id'],$actor['user_id']]);
        $code=strtoupper(bin2hex(random_bytes(8)));
        $this->query('INSERT INTO receipt_routes (business_id,user_id,connection_id,phone,challenge_hash,expires_at,daily)
            VALUES (?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE),?)',
            [$actor['business_id'],$actor['user_id'],$conn,$phone,hash('sha256',$code),(int)($daily && $actor['role']==='owner')]);
        return 'LAPORAN '.$code;
    }

    public function staffMessage(int $business,int $conn,array $body): bool
    {
        $route=$this->query('SELECT * FROM receipt_routes WHERE business_id=? AND connection_id=? AND phone=? FOR UPDATE',[$business,$conn,$body['from']])->fetch(PDO::FETCH_ASSOC);
        if (!$route) { return false; }
        $text=strtoupper(trim($body['text']));
        if ($text==='BATAL LAPORAN' || ($route['verified_at'] && $text==='STOP')) {
            $this->query('DELETE FROM receipt_routes WHERE business_id=? AND user_id=?',[$business,$route['user_id']]);
            return true;
        }
        $verified=$route['verified_at']!==null;
        $challenge=preg_match('/^LAPORAN ([A-F0-9]{16})$/D',$text,$m)===1;
        if ($challenge) {
            $verified=(bool)$this->query('UPDATE receipt_routes SET verified_at=UTC_TIMESTAMP(),challenge_hash=NULL,expires_at=NULL
                WHERE business_id=? AND user_id=? AND expires_at>UTC_TIMESTAMP() AND challenge_hash=?',[$business,$route['user_id'],hash('sha256',$m[1])])->rowCount();
        }
        if ($verified) { $this->resumeAlerts($business,(int)$route['user_id']); }
        return $challenge || $verified;
    }

    public function resumeAlerts(int $business,int $reviewer): void
    {
        $this->query("UPDATE receipt_notices n JOIN payment_receipts r ON r.id=n.receipt_id AND r.business_id=n.business_id
            JOIN receipt_settings s ON s.business_id=n.business_id AND s.enabled=1 AND s.reviewer_id=?
            SET n.state='pending',n.changed_at=UTC_TIMESTAMP() WHERE n.business_id=? AND n.kind='alert' AND r.state='pending'
            AND n.state IN ('template_pending','no_recipient','unavailable')",[$reviewer,$business]);
    }

    public function decodeBody(array $row): array
    {
        return json_decode($this->seal->open($row['body_ciphertext'],$row['body_nonce'],$row['body_tag'],(int)$row['body_key_version']),true,32,JSON_THROW_ON_ERROR);
    }

    /** Called in the same transaction as the incoming message archive. */
    public function capture(int $business,int $conn,int $thread,int $event,array $body): bool
    {
        if (!isset($body['proof']) || empty($this->settings($business)['enabled'])) { return false; }
        $timestamp=(int)$body['timestamp'];
        if ($timestamp>9999999999) { $timestamp=intdiv($timestamp,1000); }
        $duplicate=$this->query('SELECT id FROM payment_receipts WHERE business_id=? AND conversation_id=? AND proof_hash=? FOR UPDATE',[$business,$thread,$body['proof']['hash']])->fetchColumn();
        if ($duplicate!==false) {
            $this->query("UPDATE payment_receipts SET provider_media_id=?,media_attempts=0,media_state='waiting',retry_at=UTC_TIMESTAMP()
                WHERE id=? AND business_id=? AND media_state='unavailable'",[$body['proof']['id'],$duplicate,$business]);
            return true;
        }
        $previous=$this->query("SELECT * FROM ai_messages WHERE business_id=? AND connection_id=? AND conversation_id=?
            AND (source_event_id IS NULL OR source_event_id<>?) AND message_at BETWEEN DATE_SUB(FROM_UNIXTIME(?),INTERVAL 24 HOUR) AND FROM_UNIXTIME(?)
            AND (direction='in' OR status IN ('sent','delivered','read')) ORDER BY id DESC LIMIT 20",
            [$business,$conn,$thread,$event,$timestamp,$timestamp])->fetchAll(PDO::FETCH_ASSOC);
        $context=false; $order=null; $orders=0; $first=true; $buyerNote='';
        foreach ($previous as $row) {
            $data=$this->decodeBody($row);
            if (!empty($data['receipt_received'])) { break; }
            $line=trim((string)($data['text'] ?? ''));
            if ($buyerNote==='' && $row['direction']==='in' && preg_match('/\b(?:saya (?:nak|mahu) (?:beli|order|tempah|pesan)|i (?:want to order|ordered))\b/iu',$line)) {
                $buyerNote=ReceiptEvidence::clipped($line,480);
            }
            if (isset($data['purchase'])) { $orders++; $order=$data['purchase']; $order['ref']='WA-'.$row['source_event_id']; }
            if ($first && ($row['direction']==='in' || ($data['payment'] ?? 'none')!=='none')) {
                $context=isset($data['purchase']) || ReceiptEvidence::claimsPayment($data['text'] ?? '') || in_array($data['payment'] ?? '',['qr','bank'],true);
                $first=false;
            }
        }
        $caption=trim($body['proof']['caption']);
        if (!ReceiptEvidence::claimsPayment($caption) && !($caption==='' && $context)) { return false; }
        if ($orders!==1) { $order=null; }
        $this->query("INSERT INTO payment_receipts (id,public_id,business_id,connection_id,conversation_id,buyer_label,provider_media_id,proof_hash,mime,buyer_note,summary,amount_minor,order_ref,retry_at,created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP())",[$event,bin2hex(random_bytes(12)),$business,$conn,$thread,ReceiptEvidence::clipped(trim((string)($body['name'] ?? '')),80),$body['proof']['id'],$body['proof']['hash'],$body['proof']['mime'],$buyerNote,
            $order['summary'] ?? '',$order['amount'] ?? null,$order['ref'] ?? null]);
        $this->notice($business,$event,'alert','alert-'.$event);
        return true;
    }

    public function notice(int $business,?int $id,string $kind,string $key): void
    {
        $this->query("INSERT INTO receipt_notices (business_id,receipt_id,kind,dispatch_key,created_at,changed_at) VALUES (?,?,?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP())
            ON DUPLICATE KEY UPDATE id=id",[$business,$id,$kind,$key]);
    }

    public function receipt(int $business,string $public,bool $lock=false): array
    {
        $row=$this->query('SELECT id,public_id,business_id,conversation_id,connection_id,bank_reference,buyer_label,buyer_note,summary,order_ref,amount_minor,media_state,state,created_at,reviewed_at
            FROM payment_receipts WHERE business_id=? AND public_id=?'.($lock?' FOR UPDATE':''),[$business,$public])->fetch(PDO::FETCH_ASSOC);
        if (!$row) { throw new AuthException('Resit tidak ditemui dalam kedai ini.',404); }
        return $row;
    }

    /** Caller holds a transaction so the decision and its one buyer notice commit together. */
    public function decide(array $actor,string $public,string $action,array $input): void
    {
        $this->authorize($actor);
        $b=$actor['business_id']; $r=$this->receipt($b,$public,true);
        if ($r['state']==='confirmed' || ($r['state']==='clarify' && $action!=='confirm')) { throw new AuthException('Resit ini sudah disemak. Muat semula senarai.',409); }
        $summary=$r['summary']; $amount=$r['amount_minor']; $ref=$r['order_ref']; $confirmed=null; $transaction=null;
        if ($action==='confirm') {
            if ($r['media_state']!=='ready' || empty($input['bank_checked'])) { throw new AuthException('Semak resit asal dan transaksi bank dahulu.',409); }
            $ref=$ref ?: trim((string)($input['ref'] ?? ''));
            $summary=$summary ?: trim((string)($input['summary'] ?? ''));
            $amount=$amount ?? ReceiptEvidence::cents((string)($input['amount'] ?? ''));
            if (!preg_match('/^[\pL\pN._ -]{1,80}$/uD',$ref) || $summary==='' || strlen($summary)>500 || $amount===null || $amount<=0) {
                throw new AuthException('Lengkapkan nombor pesanan, item dan jumlah MYR yang disemak.',400);
            }
            $transaction=trim((string)($input['bank_reference'] ?? ''));
            if (!preg_match('/^[\pL\pN._\/ -]{1,100}$/uD',$transaction)) { throw new AuthException('Masukkan rujukan unik transaksi bank yang dipadankan.',400); }
            $confirmed=$ref; $state='confirmed';
        } elseif ($action==='clarify') { $state='clarify'; }
        else { throw new AuthException('Tindakan tidak sah.',400); }
        try {
            $this->query('UPDATE payment_receipts SET state=?,summary=?,amount_minor=?,order_ref=?,confirmed_ref=?,bank_reference=?,reviewed_by=?,reviewed_at=UTC_TIMESTAMP() WHERE id=? AND business_id=?',
                [$state,$summary,$amount,$ref,$confirmed,$transaction,$actor['user_id'],$r['id'],$b]);
        } catch (\PDOException $e) {
            if ((int)($e->errorInfo[1] ?? 0)===1062) { throw new AuthException('Pesanan atau rujukan bank ini sudah mempunyai bayaran yang disahkan.',409); }
            throw $e;
        }
        $this->notice($b,(int)$r['id'],$state,'decision-'.$r['id'].'-'.$state);
    }
}
