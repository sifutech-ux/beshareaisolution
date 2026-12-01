<?php
declare(strict_types=1);
namespace BesharOs;

use PDO;
require_once __DIR__.'/ReceiptReview.php';

/** Receipt downloads may be repeated. Dispatch claims are committed before any outbound send. */
final class ReceiptDispatch
{
    public function __construct(private ReceiptReview $store,private string $version,private WhatsAppTextSender $sender,private ?\Closure $download=null,private ?MetaGraph $graph=null) {}

    private function connection(int $business,int $id): ?array
    {
        $row=$this->store->query("SELECT * FROM whatsapp_connections WHERE business_id=? AND id=? AND token_state='verified' AND disconnected_at IS NULL
            AND registration_state='registered' AND webhook_state='subscribed' AND (token_expires_at IS NULL OR token_expires_at>UTC_TIMESTAMP())",[$business,$id])->fetch(PDO::FETCH_ASSOC);
        if (!$row) { return null; }
        $row['token']=$this->store->seal->open($row['token_ciphertext'],$row['token_nonce'],$row['token_tag'],(int)$row['token_key_version']);
        return $row;
    }

    public function run(int $business,?float $deadline=null): void
    {
        $s=$this->store;
        $s->query("UPDATE receipt_notices SET state='unknown',changed_at=UTC_TIMESTAMP() WHERE business_id=? AND state='sending' AND changed_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 5 MINUTE)",[$business]);
        if (empty($s->settings($business)['enabled'])) { return; }
        try { PlatformAccess::assertBusinessActive($s->db,$business); } catch (AuthException) { return; }
        $rows=$s->query("SELECT r.id,r.connection_id,r.provider_media_id,r.mime,r.proof_hash FROM payment_receipts r
            WHERE r.business_id=? AND r.media_state='waiting' AND r.retry_at<=UTC_TIMESTAMP() ORDER BY r.id LIMIT 3",[$business]);
        foreach ($rows->fetchAll(PDO::FETCH_ASSOC) as $r) {
            if ($deadline!==null && microtime(true)>=$deadline) { return; }
            try {
                $c=$this->connection($business,(int)$r['connection_id']);
                if (!$c) { throw new \RuntimeException('connection'); }
                $proof=['id'=>$r['provider_media_id'],'mime'=>$r['mime'],'hash'=>$r['proof_hash']];
                $fetch=$this->download ?? [ReceiptEvidence::class,'download'];
                $bytes=$fetch($this->version,$c['token'],$c['phone_number_id'],$proof);
                $enc=$s->seal->seal($bytes,ReceiptEvidence::MAX);
                $s->query("UPDATE payment_receipts SET file_cipher=?,file_nonce=?,file_tag=?,file_version=?,mime=?,media_state='ready' WHERE business_id=? AND id=?",
                    [$enc['ciphertext'],$enc['nonce'],$enc['tag'],$enc['version'],$proof['mime'],$business,$r['id']]);
            } catch (\Throwable) {
                $s->query("UPDATE payment_receipts SET media_state=IF(media_attempts>=5,'unavailable','waiting'),media_attempts=media_attempts+1,
                    retry_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 5 MINUTE) WHERE business_id=? AND id=?",[$business,$r['id']]);
            }
        }
        $day=gmdate('Y-m-d',time()+8*3600-86400);
        if ((int)gmdate('G',time()+8*3600)>=9) {
            $s->db->beginTransaction();
            try {
            $due=$s->query("UPDATE receipt_routes rr JOIN businesses b ON b.id=rr.business_id AND rr.user_id=b.owner_user_id
                SET rr.digest_day=? WHERE rr.business_id=? AND rr.verified_at IS NOT NULL AND rr.daily=1 AND (rr.digest_day IS NULL OR rr.digest_day<?)",[$day,$business,$day]);
            if ($due->rowCount()) {
                $s->notice($business,null,'digest','digest-'.$day);
            }
            $s->db->commit();
            } catch (\Throwable $e) { $s->db->rollBack(); throw $e; }
        }
        $jobs=$s->query("SELECT * FROM receipt_notices WHERE business_id=? AND state='pending' ORDER BY id LIMIT 8",[$business])->fetchAll(PDO::FETCH_ASSOC);
        foreach ($jobs as $j) {
            if ($deadline!==null && microtime(true)>=$deadline) { return; }
            if (!$s->query("UPDATE receipt_notices SET state='sending',changed_at=UTC_TIMESTAMP() WHERE id=? AND state='pending'",[$j['id']])->rowCount()) { continue; }
            try {
                $s->db->beginTransaction();
                $s->query('SELECT business_id FROM receipt_settings WHERE business_id=? FOR UPDATE',[$business]);
                $result=$this->sendNotice($business,$j);
                $s->db->commit();
            } catch (\Throwable) {
                if ($s->db->inTransaction()) { $s->db->rollBack(); }
                $result='unknown';
            }
            $s->query('UPDATE receipt_notices SET state=?,changed_at=UTC_TIMESTAMP() WHERE id=? AND business_id=?',[$result,$j['id'],$business]);
        }
    }

    private function sendNotice(int $business,array $job): string
    {
        $s=$this->store; $kind=$job['kind'];
        $cfg=$s->settings($business);
        if (empty($cfg['enabled'])) { return 'cancelled'; }
        PlatformAccess::assertBusinessActive($s->db,$business);
        $r=$job['receipt_id'] ? $s->query('SELECT r.id,r.public_id,r.state,r.buyer_label,r.order_ref,r.summary,r.amount_minor,r.connection_id,t.recipient,t.last_inbound_at
            FROM payment_receipts r JOIN ai_conversations t ON t.id=r.conversation_id AND t.business_id=r.business_id WHERE r.business_id=? AND r.id=?',[$business,$job['receipt_id']])->fetch(PDO::FETCH_ASSOC) : [];
        $template=false;
        if ($kind==='alert' || $kind==='digest') {
            if ($kind==='alert' && (!$r || $r['state']!=='pending')) { return 'cancelled'; }
            $role=$kind==='digest'?'b.owner_user_id':'s.reviewer_id';
            $route=$s->query("SELECT rr.* FROM receipt_routes rr JOIN businesses b ON b.id=rr.business_id
                JOIN receipt_settings s ON s.business_id=b.id JOIN business_users bu ON bu.business_id=b.id AND bu.user_id=rr.user_id
                JOIN users u ON u.id=bu.user_id WHERE b.id=? AND rr.user_id=$role AND (bu.role='admin' OR (bu.role='owner' AND b.owner_user_id=u.id))
                AND u.status='active' AND rr.verified_at IS NOT NULL FOR UPDATE",[$business])->fetch(PDO::FETCH_ASSOC);
            if (!$route || ($kind==='digest' && !$route['daily'])) { return 'no_recipient'; }
            $conn=(int)$route['connection_id']; $to=$route['phone'];
            if ($kind==='alert') {
                $total=$r['amount_minor']===null?'Pesanan belum dipadankan':$r['order_ref'].' · '.$r['summary'].' · RM'.number_format($r['amount_minor']/100,2);
                $customer=($r['buyer_label'] ?: 'Pembeli').' (•••• '.substr($r['recipient'],-4).')';
                $report='Resit #'.$r['id'].' menunggu semakan. '.$customer.' · '.$total;
            } else {
                $day=substr($job['dispatch_key'],7);
                $start=strtotime($day.' 00:00:00 +0800');
                $sum=$s->query("SELECT state,COUNT(*) n,SUM(amount_minor) amount,SUM(amount_minor IS NULL) unmatched FROM payment_receipts
                    WHERE business_id=? AND created_at>=FROM_UNIXTIME(?) AND created_at<FROM_UNIXTIME(?) GROUP BY state",[$business,$start,$start+86400])->fetchAll(PDO::FETCH_UNIQUE|PDO::FETCH_ASSOC);
                $report=$day.' · Disahkan '.($sum['confirmed']['n'] ?? 0).' (RM'.number_format(($sum['confirmed']['amount'] ?? 0)/100,2).'), menunggu '.($sum['pending']['n'] ?? 0).' (jumlah diketahui RM'.number_format(($sum['pending']['amount'] ?? 0)/100,2).', belum dipadankan '.($sum['pending']['unmatched'] ?? 0).'), perlu penjelasan '.($sum['clarify']['n'] ?? 0);
            }
            $report=ReceiptEvidence::clipped(preg_replace('/[\pC\s]+/u',' ',$report),750);
            $last=$s->query('SELECT last_inbound_at FROM ai_conversations WHERE business_id=? AND connection_id=? AND recipient=?',[$business,$conn,$to])->fetchColumn();
            $template=!$last || strtotime($last.' UTC')<=time()-86340;
            $text=$report."\nSemak di ".ReceiptEvidence::DESK.($kind==='alert'?'?r='.$r['public_id']:'');
        } else {
            if (!$r || $r['state']!==$kind) { return 'cancelled'; }
            if (!$r['last_inbound_at'] || strtotime($r['last_inbound_at'].' UTC')<=time()-86340) { return 'window_closed'; }
            $to=$r['recipient']; $conn=(int)$r['connection_id'];
            $text=$kind==='confirmed'?'Bayaran untuk pesanan '.$r['order_ref'].' sebanyak RM'.number_format($r['amount_minor']/100,2).' telah disahkan oleh kedai. Terima kasih!':
                'Kedai memerlukan penjelasan untuk memadankan bayaran. Boleh berikan nombor pesanan dan rujukan transaksi?';
        }
        $c=$this->connection($business,$conn);
        if (!$c) { return 'unavailable'; }
        if ($template) {
            try { $status=$this->graph?->receiptTemplate($c['token'],$c['waba_id']); }
            catch (\Throwable) { return 'template_pending'; }
            if ($status!=='APPROVED') { return 'template_pending'; }
        }
        $result=$template?$this->sender->receiptReport($c['token'],$c['phone_number_id'],$to,$report):$this->sender->send($c['token'],$c['phone_number_id'],$to,$text);
        return $result['sent']?'sent':($result['ambiguous']?'unknown':'failed');
    }
}
