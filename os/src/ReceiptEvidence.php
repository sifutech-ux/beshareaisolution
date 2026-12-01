<?php
declare(strict_types=1);
namespace BesharOs;

final class ReceiptEvidence
{
    public const MAX = 5242880;
    public const DESK = 'https://beshareaisolution.com/whatsapp/akaun/resit.php';
    public const TEMPLATE = 'beshare_laporan_bayaran_v1';
    public const TEMPLATE_BODY = "Laporan bayaran kedai anda: {{1}}. Semak rekod di " . self::DESK;

    /** Extract signed message fields only. Never accept a download URL from a webhook. */
    public static function fields(array $message): array
    {
        $type = $message['type'] ?? '';
        if ($type === 'order') {
            $items = $message['order']['product_items'] ?? [];
            if (!is_array($items) || !$items || count($items)>30) { return []; }
            $names = []; $total = 0;
            foreach ($items as $item) {
                $sku = $item['product_retailer_id'] ?? null;
                $qty = filter_var($item['quantity'] ?? null,FILTER_VALIDATE_INT);
                $price = self::cents((string)($item['item_price'] ?? ''));
                if (!is_string($sku) || trim($sku)==='' || strlen($sku)>80 || $qty<1 || $qty>9999
                    || ($item['currency'] ?? '') !== 'MYR' || $price===null) { return []; }
                $total += $qty*$price;
                $names[] = $sku.' × '.$qty;
            }
            return ['purchase'=>['summary'=>ReceiptEvidence::clipped(implode(', ',$names),490),'amount'=>$total]];
        }
        if (!in_array($type,['image','document'],true)) { return []; }
        $media = $message[$type] ?? [];
        if (!is_array($media) || !preg_match('/^\d{5,32}$/D',(string)($media['id'] ?? ''))
            || !in_array($media['mime_type'] ?? '', ['image/png','image/jpeg','application/pdf'],true)) { return []; }
        $hash = $media['sha256'] ?? '';
        if (!is_string($hash)) { return []; }
        if (!preg_match('/^[a-f0-9]{64}$/iD',$hash)) {
            $raw = base64_decode($hash,true);
            if (!is_string($raw) || strlen($raw)!==32) { return []; }
            $hash=bin2hex($raw);
        }
        return ['proof'=>['id'=>(string)$media['id'],'mime'=>$media['mime_type'],'hash'=>strtolower($hash),
            'caption'=>ReceiptEvidence::clipped((string)($media['caption'] ?? ''),800)]];
    }

    /** Keep only whole UTF-8 characters up to the byte limit of an archived field. */
    public static function clipped(string $text,int $limit): string
    {
        $text=substr($text,0,$limit);
        while ($text!=='' && !preg_match('//u',$text)) { $text=substr($text,0,-1); }
        return $text;
    }

    public static function cents(string $amount): ?int
    {
        if (!preg_match('/^(\d{1,8})(?:\.(\d{1,2}))?$/D',trim($amount),$m)) { return null; }
        return (int)$m[1]*100+(int)str_pad($m[2] ?? '',2,'0');
    }

    public static function claimsPayment(string $text): bool
    {
        if (str_contains($text,'?') || preg_match('/\b(belum|jangan|contoh|sampel|sample|bukan|not|unpaid|macam mana|bagaimana|how to|nak bayar|boleh bayar)\b/iu',$text)) { return false; }
        return preg_match('/\b(resit(?:\s+bayaran)?|bukti (?:bayaran|pembayaran|transfer)|payment (?:receipt|proof)|proof of payment|(?:dah|sudah|telah)\s+(?:buat\s+)?(?:bayar|transfer|bank in|pindah)|(?:i(?:.ve)?|already) paid)\b/iu',$text)===1;
    }

    public static function download(string $version,string $token,string $phone,array $proof): string
    {
        if (!preg_match('/^v\d+\.\d+$/D',$version) || !preg_match('/^\d{5,32}$/D',$phone)
            || !preg_match('/^\d{5,32}$/D',$proof['id']) || preg_match('/[\r\n]/',$token)) { throw new \RuntimeException('media_scope'); }
        $data=json_decode(self::get('https://graph.facebook.com/'.$version.'/'.$proof['id'].'?phone_number_id='.$phone,$token,32768),true);
        $url=$data['url'] ?? '';
        $parts=is_string($url)?parse_url($url):false;
        if (!$parts || ($parts['scheme'] ?? '')!=='https' || ($parts['host'] ?? '')!=='lookaside.fbsbx.com'
            || isset($parts['user']) || isset($parts['pass']) || isset($parts['port']) || ($data['mime_type'] ?? '')!==$proof['mime']
            || (string)($data['id'] ?? '')!==$proof['id'] || (int)($data['file_size'] ?? 0)>self::MAX) { throw new \RuntimeException('media_metadata'); }
        $bytes=self::get($url,$token,self::MAX);
        if (!hash_equals($proof['hash'],hash('sha256',$bytes)) || (new \finfo(FILEINFO_MIME_TYPE))->buffer($bytes)!==$proof['mime']) {
            throw new \RuntimeException('media_invalid');
        }
        return $bytes;
    }

    private static function get(string $url,string $token,int $limit): string
    {
        $bytes=''; $ch=curl_init($url);
        curl_setopt_array($ch,[CURLOPT_HTTPHEADER=>['Authorization: Bearer '.$token], CURLOPT_FOLLOWLOCATION=>false,
            CURLOPT_PROTOCOLS=>CURLPROTO_HTTPS,CURLOPT_CONNECTTIMEOUT=>3,CURLOPT_TIMEOUT=>10,
            CURLOPT_WRITEFUNCTION=>static function($ch,string $part) use (&$bytes,$limit): int {
                if (strlen($part)+strlen($bytes)>$limit) { return 0; }
                $bytes.=$part; return strlen($part);
            }]);
        $ok=curl_exec($ch); $status=curl_getinfo($ch,CURLINFO_RESPONSE_CODE); curl_close($ch);
        if (!$ok || $status!==200 || $bytes==='') { throw new \RuntimeException('media_unavailable'); }
        return $bytes;
    }
}
