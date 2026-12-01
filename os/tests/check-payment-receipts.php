<?php
declare(strict_types=1);

use BesharOs\{AiReplyWorker, Membership, ReceiptDispatch, ReceiptEvidence, ReceiptReview, SqlScript, WhatsAppTextSender, WhatsAppWebhook};
require __DIR__.'/admin-fixture.php';
require __DIR__.'/../src/AiReplyDispatcher.php';
$f=adminFixture();
$db=$f['pdo']; $seal=$f['seal']; $business=$f['tenantA']['business_id'];
$owner=$f['tenantA']['member'];
$admin=Membership::require($db,$f['users']['tenantAdmin'],$business);
$staff=Membership::require($db,$f['users']['staff'],$business);
$ddl=file_get_contents(__DIR__.'/../migrations/0011_receipt_review.up.sql');
foreach (SqlScript::statements($ddl) as $q) { $db->exec($q); }
$store=new ReceiptReview($db,$seal);
adminAssert(ReceiptReview::installed($db),'additive receipt schema');
adminAssert(empty($store->settings($business)['enabled']),'default off');
adminDenied(fn()=>$store->authorize($admin),403,'undelegated admin');
$store->configure($owner,true,$admin['user_id']);
$store->authorize($admin);
adminDenied(fn()=>$store->authorize($staff),403,'ordinary staff');
adminDenied(fn()=>$store->configure($admin,false,$owner['user_id']),403,'only owner can change reporting');
$buyer='60100001111'; $reviewer='60100002222'; $phoneId='72000000001'; $waba='71000000001';
$key=$seal->seal('synthetic-receipt-test-token',2048);
adminSql($db,"INSERT INTO whatsapp_connections (business_id,waba_id,phone_number_id,display_phone,token_state,webhook_state,registration_state,token_ciphertext,token_nonce,token_tag,token_key_version,subscribed_at,created_at,updated_at)
    VALUES (?,?,?,'+60100009999','verified','subscribed','registered',?,?,?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP(),UTC_TIMESTAMP())",
    [$business,$waba,$phoneId,$key['ciphertext'],$key['nonce'],$key['tag'],$key['version']]);
$conn=(int)$db->lastInsertId();
$knowledge='Kedai ujian menerima pindahan bank.';
$k=$seal->seal($knowledge,8000);
adminSql($db,"INSERT INTO ai_reply_settings (business_id,connection_id,enabled,knowledge_ciphertext,knowledge_nonce,knowledge_tag,knowledge_key_version,knowledge_revision,knowledge_hash,approved_by,approved_at,allowlist_json,daily_limit,activation_at,created_at,updated_at)
    VALUES (?,?,1,?,?,?,?,1,?,?,UTC_TIMESTAMP(),?,20,DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 HOUR),UTC_TIMESTAMP(),UTC_TIMESTAMP())",
    [$business,$conn,$k['ciphertext'],$k['nonce'],$k['tag'],$k['version'],hash('sha256',$knowledge),$owner['user_id'],json_encode([$buyer,'60100003333'])]);
$sent=[]; $acks=[]; $counter=0; $files=0;
$sender=new WhatsAppTextSender('v23.0',function($method,$url,$headers,$body) use (&$sent){
    $data=json_decode($body,true,32,JSON_THROW_ON_ERROR);
    $sent[]=$data; $to=$data['to'];
    return ['status'=>200,'body'=>json_encode(['messaging_product'=>'whatsapp','contacts'=>[['input'=>$to,'wa_id'=>$to]],'messages'=>[['id'=>'wamid.report.'.count($sent)]]])];
});
$download=function($version,$token,$phone,$proof) use (&$files,$phoneId){
    adminAssert($phone===$phoneId && $token==='synthetic-receipt-test-token','tenant-bound media read');
    $files++; return 'original-'.$proof['id'];
};
$dispatch=new ReceiptDispatch($store,'v23.0',$sender,$download);
$worker=new AiReplyWorker($db,$seal,
    fn()=>['reply'=>'Boleh beritahu item yang diperlukan?','handoff'=>false],
    function($token,$phone,$to,$text) use (&$acks) {
        $acks[]=$text; return ['sent'=>true,'ambiguous'=>false,'message_id'=>'wamid.ack.test.'.count($acks),'error'=>null];
    },null,null,false,false,null,$store,$dispatch);
$incoming=function(string $from,string $type,array $content) use (&$counter,$db,$seal,$worker,$business,$waba,$phoneId) {
    $m=['from'=>$from,'timestamp'=>(string)time(),'id'=>'wamid.receipt.test.'.++$counter,'type'=>$type,$type=>$content];
    $raw=json_encode(['object'=>'whatsapp_business_account','entry'=>[['id'=>$waba,'changes'=>[['field'=>'messages','value'=>['metadata'=>['phone_number_id'=>$phoneId],'contacts'=>[['wa_id'=>$from,'profile'=>['name'=>'Pembeli ujian']]],'messages'=>[$m]]]]]]],JSON_THROW_ON_ERROR);
    adminAssert(WhatsAppWebhook::signatureMatches($raw,'sha256='.hash_hmac('sha256',$raw,'test-only'),'test-only'),'signed synthetic webhook');
    (new WhatsAppWebhook($db,$seal))->ingest($raw); $worker->run($business);
};
$code=$store->pair($admin,$conn,$reviewer,false);
$incoming('60100004444','text',['body'=>$code]);
adminAssert(!$store->query('SELECT verified_at FROM receipt_routes')->fetchColumn(),'wrong phone cannot pair');
$incoming($reviewer,'text',['body'=>$code]);
adminAssert((bool)$store->query('SELECT verified_at FROM receipt_routes')->fetchColumn(),'recipient verified by incoming webhook');
$incoming($buyer,'order',['product_items'=>[['product_retailer_id'=>'Teh','quantity'=>3,'item_price'=>'12.50','currency'=>'MYR']]]);
$image=static fn(string $id,string $caption)=>['id'=>$id,'mime_type'=>'image/jpeg','sha256'=>base64_encode(hash('sha256','original-'.$id,true)),'caption'=>$caption];
$incoming($buyer,'image',$image('10001',''));
$r=$store->query('SELECT * FROM payment_receipts WHERE business_id=?',[$business])->fetch();
adminAssert($r && $r['state']==='pending' && $r['media_state']==='ready','receipt archived waiting for human');
adminAssert(str_contains(end($acks),'Kedai akan semak') && count($sent)===1 && $sent[0]['to']===$reviewer,'only acknowledgement to buyer and report to reviewer');
adminAssert((int)$r['amount_minor']===3750 && $r['summary']==='Teh × 3','signed order items and exact amount');
adminAssert($seal->open($r['file_cipher'],$r['file_nonce'],$r['file_tag'],(int)$r['file_version'])==='original-10001','encrypted evidence round trip');
adminAssert(str_contains($sent[0]['text']['body'],$r['public_id']) && !str_contains($sent[0]['text']['body'],'original-10001'),'report carries protected link');
adminDenied(fn()=>$store->receipt($f['tenantB']['business_id'],$r['public_id']),404,'foreign tenant receipt');
$incoming($buyer,'image',$image('10001','Ini resit bayaran'));
adminAssert((int)$store->query('SELECT COUNT(*) FROM payment_receipts')->fetchColumn()===1 && $files===1 && count($sent)===1,'same receipt does not create a second notification or download');
$decide=function($record,$action,$values) use ($db,$store,$admin) {
    $db->beginTransaction();
    try { $store->decide($admin,$record['public_id'],$action,$values); $db->commit(); }
    catch (Throwable $e) { $db->rollBack(); throw $e; }
};
adminDenied(fn()=>$decide($r,'confirm',[]),409,'bank check required');
$decide($r,'clarify',[]); $dispatch->run($business);
adminAssert(end($sent)['to']===$buyer && str_contains(end($sent)['text']['body'],'memerlukan penjelasan'),'clarification to correct buyer');
$decide($r,'confirm',['bank_checked'=>1,'bank_reference'=>'TESTBANK100']); $dispatch->run($business);
adminAssert(end($sent)['to']===$buyer && str_contains(end($sent)['text']['body'],'RM37.50 telah disahkan'),'confirmation after reviewer decision');
$n=count($sent); $dispatch->run($business);
adminAssert(count($sent)===$n,'decision sent once');
adminDenied(fn()=>$decide($r,'confirm',['bank_checked'=>1,'bank_reference'=>'TESTBANK100']),409,'second approval rejected');
$incoming('60100003333','image',$image('10002','Contoh resit'));
adminAssert((int)$store->query('SELECT COUNT(*) FROM payment_receipts')->fetchColumn()===1,'example is not proof of payment');
$store->query("UPDATE ai_conversations SET last_inbound_at=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 2 DAY) WHERE recipient=?",[$reviewer]);
$incoming('60100003333','image',$image('10003','Bukti bayaran'));
$r2=$store->query('SELECT * FROM payment_receipts WHERE id<>?',[$r['id']])->fetch();
adminAssert($r2 && $r2['amount_minor']===null && $r2['order_ref']===null,'unknown order remains unmatched');
adminAssert(count($sent)===$n && $store->query("SELECT state FROM receipt_notices WHERE receipt_id=? AND kind='alert'",[$r2['id']])->fetchColumn()==='template_pending','record retained when WhatsApp template unavailable');
$transport=new class implements BesharOs\MetaTransport {
    public string $state='PENDING';
    public function call(string $method,string $url,array $headers,string $body): array {
        adminAssert($method==='GET','dispatcher never creates templates');
        return ['status'=>200,'json'=>['data'=>[['name'=>ReceiptEvidence::TEMPLATE,'language'=>'ms','category'=>'UTILITY',
            'status'=>$this->state,'components'=>[['type'=>'BODY','text'=>ReceiptEvidence::TEMPLATE_BODY]]]]]];
    }
};
$checked=new ReceiptDispatch($store,'v23.0',$sender,$download,new BesharOs\MetaGraph('123456','test','v23.0',$transport));
$store->resumeAlerts($business,$admin['user_id']); $checked->run($business);
adminAssert(count($sent)===$n,'pending template never sends out of window');
$transport->state='APPROVED';
$store->resumeAlerts($business,$admin['user_id']); $checked->run($business);
adminAssert(count($sent)===$n+1 && end($sent)['template']['name']===ReceiptEvidence::TEMPLATE && end($sent)['to']===$reviewer,'approved report template reaches chosen admin');
$n=count($sent);
$input=['bank_checked'=>1,'bank_reference'=>'TESTBANK100','summary'=>'Teh ais','ref'=>'UJI-1','amount'=>'8.50'];
adminDenied(fn()=>$decide($r2,'confirm',$input),409,'bank transfer cannot settle two claims');
$store->query("UPDATE ai_conversations SET last_inbound_at=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 2 DAY) WHERE id=?",[$r2['conversation_id']]);
$input['bank_reference']='TESTBANK101';
$decide($r2,'confirm',$input); $dispatch->run($business);
adminAssert(count($sent)===$n && $store->query("SELECT state FROM receipt_notices WHERE receipt_id=? AND kind='confirmed'",[$r2['id']])->fetchColumn()==='window_closed','expired buyer window is surfaced without sending');
foreach (SqlScript::statements(file_get_contents(__DIR__.'/../migrations/0007_customer_ai.up.sql')) as $q) { $db->exec($q); }
$dispatcher=new BesharOs\AiReplyDispatcher($db,false,true);
$store->query("UPDATE receipt_notices SET state='pending' WHERE receipt_id=? AND kind='alert'",[$r2['id']]);
adminAssert(in_array($business,$dispatcher->inspect()['next_businesses'],true),'production cron discovers outstanding receipt work');
$store->configure($owner,true,$owner['user_id']);
adminDenied(fn()=>$store->authorize($admin),403,'removed reviewer loses access immediately');
echo "PASS payment receipt review ($adminChecks synthetic checks)\n";
