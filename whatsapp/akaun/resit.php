<?php
declare(strict_types=1);

use BesharOs\{AuthException, CredentialSession, Csrf, Db, Membership, MetaCallException, MetaGraph, PrivateConfig, ReceiptEvidence, ReceiptReview, SessionCookie, TokenSeal};

require dirname(__DIR__, 2).'/os/src/bootstrap.php';
require dirname(__DIR__).'/sambungan/ids.php';

header('Cache-Control: private, no-store');
header('Referrer-Policy: no-referrer');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
$secure = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
ini_set('session.use_strict_mode','1');
ini_set('session.use_only_cookies','1');
session_name(SessionCookie::NAME);
session_set_cookie_params(SessionCookie::parameters($secure));
session_start();

function h(mixed $value): string { return htmlspecialchars((string)$value,ENT_QUOTES|ENT_SUBSTITUTE,'UTF-8'); }
function fields(string $action): string {
    global $csrf,$actor;
    return '<input type="hidden" name="action" value="'.h($action).'"><input type="hidden" name="csrf" value="'.h($csrf).'"><input type="hidden" name="shop" value="'.h($actor['public_id']).'">';
}
function receiptTime(string $utc): string { return gmdate('d/m/Y H:i',strtotime($utc.' UTC')+28800); }

$states=['pending'=>'Menunggu semakan','confirmed'=>'Bayaran disahkan','clarify'=>'Perlu penjelasan'];
$notices=['sent'=>'Diterima oleh WhatsApp','pending'=>'Dalam giliran','sending'=>'Sedang dihantar','unknown'=>'Penghantaran belum pasti',
    'cancelled'=>'Dibatalkan','unavailable'=>'Sambungan terputus','no_recipient'=>'Nombor penerima belum disahkan',
    'template_pending'=>'Templat belum tersedia','failed'=>'Penghantaran gagal','window_closed'=>'Tempoh balasan tamat. Hubungi pembeli secara manual.'];
$mediaLabels=['waiting'=>'Sedang mengambil fail asal','ready'=>'Fail asal tersedia','unavailable'=>'Fail asal tidak dapat diambil. Minta pembeli hantar semula.'];
$kinds=['alert'=>'Makluman penyemak','confirmed'=>'Pengesahan kepada pembeli','clarify'=>'Permintaan penjelasan','digest'=>'Ringkasan pemilik'];
$err=null; $authorized=false; $one=null; $flash='';
try {
    $method=$_SERVER['REQUEST_METHOD'] ?? 'GET';
    if (!in_array($method,['GET','POST'],true)) { throw new AuthException('Kaedah tidak dibenarkan.',405); }
    $user=(int)($_SESSION['user_id'] ?? 0);
    $shop=(int)($_SESSION['business_id'] ?? 0);
    if (!$user || !$shop) { throw new AuthException('Log masuk ke akaun kedai anda untuk membuka semakan resit.',401); }
    $db=Db::connect();
    CredentialSession::assertCurrent($db,$_SESSION);
    $actor=Membership::require($db,$user,$shop);
    $config=PrivateConfig::load();
    $seal=TokenSeal::tryFrom(is_array($config)?$config:null);
    if (!$seal || !ReceiptReview::installed($db)) { throw new AuthException('Semakan resit sedang disediakan. Cuba lagi sebentar.',503); }
    $store=new ReceiptReview($db,$seal);
    $store->authorize($actor);
    $owner=$actor['role']==='owner';
    $csrf=Csrf::issue($_SESSION);
    $flashKey='receipt_flash_'.$shop.'_'.$user;
    $cfg=$store->settings($shop);
    $connections=$store->query("SELECT id,display_phone FROM whatsapp_connections WHERE business_id=? AND disconnected_at IS NULL AND token_state='verified' AND registration_state='registered' AND webhook_state='subscribed'",[$shop])->fetchAll();
    if ($method==='POST') {
        Csrf::check($_SESSION,(string)($_POST['csrf'] ?? ''));
        if (($_POST['shop'] ?? '')!==$actor['public_id']) { throw new AuthException('Kedai aktif telah berubah. Buka semula halaman ini.',409); }
        $action=(string)($_POST['action'] ?? '');
        $target=(string)($_POST['receipt'] ?? '');
        $destination='resit.php';
        $db->beginTransaction();
        if ($action==='settings') {
            $store->configure($actor,isset($_POST['enabled']),(int)($_POST['reviewer'] ?? 0));
            $flash='Tetapan kedai disimpan.';
        } elseif ($action==='pair' && !empty($cfg['enabled']) && isset($_POST['consent'])) {
            $conn=(int)($_POST['connection'] ?? 0);
            $dest=array_column($connections,'display_phone','id')[$conn] ?? null;
            if (!$dest) { throw new AuthException('Pilih sambungan WhatsApp kedai yang aktif.',400); }
            $code=$store->pair($actor,$conn,(string)($_POST['phone'] ?? ''),isset($_POST['daily']));
            $flash='Dalam 15 minit, hantar '.$code.' dari nombor penerima ke WhatsApp kedai '.$dest.'. Muat semula halaman selepas menghantar.';
        } elseif ($action==='unpair') {
            $store->query('DELETE FROM receipt_routes WHERE business_id=? AND user_id=?',[$shop,$user]);
            $flash='Nombor anda telah dikeluarkan daripada laporan WhatsApp.';
        } elseif ($action==='confirm' || $action==='clarify') {
            $store->decide($actor,$target,$action,$_POST);
            $flash=$action==='confirm'?'Bayaran disahkan.':'Permintaan penjelasan direkodkan.';
            $destination='?r='.rawurlencode($target);
        } elseif ($action==='retry') {
            $r=$store->receipt($shop,$target,true);
            $store->query("UPDATE receipt_notices SET state='pending',changed_at=UTC_TIMESTAMP() WHERE business_id=? AND receipt_id=? AND kind='alert' AND state IN ('template_pending','no_recipient','failed','unavailable') AND ?='pending'",[$shop,$r['id'],$r['state']]);
            $flash='Status makluman dikemas kini.';
            $destination='?r='.rawurlencode($target);
        } elseif ($action==='template' && $owner && !empty($cfg['enabled'])) {
            $c=$store->query("SELECT * FROM whatsapp_connections WHERE business_id=? AND id=? AND disconnected_at IS NULL AND token_state='verified'",[$shop,(int)($_POST['connection'] ?? 0)])->fetch();
            if (!$c || empty($config['app_secret'])) { throw new AuthException('Sambungan Meta belum tersedia.',409); }
            $db->commit();
            $throttle='receipt_template_'.$shop.'_'.$c['id'];
            if (time()-(int)($_SESSION[$throttle] ?? 0)<30) { throw new AuthException('Tunggu 30 saat sebelum semak semula.',429); }
            $_SESSION[$throttle]=time();
            $token=$seal->open($c['token_ciphertext'],$c['token_nonce'],$c['token_tag'],(int)$c['token_key_version']);
            $graph=new MetaGraph(BESHARE_META_APP_ID,$config['app_secret'],BESHARE_META_GRAPH);
            $status=$graph->receiptTemplate($token,$c['waba_id'],true);
            if ($status==='APPROVED') {
                $route=$store->query('SELECT rr.user_id FROM receipt_routes rr JOIN receipt_settings rs ON rs.business_id=rr.business_id AND rs.reviewer_id=rr.user_id WHERE rr.business_id=? AND rr.connection_id=? AND rr.verified_at IS NOT NULL',[$shop,$c['id']])->fetchColumn();
                if ($route) { $store->resumeAlerts($shop,(int)$route); }
            }
            $flash='Status templat WhatsApp untuk nombor kedai ini ialah '.$status.'.';
        } else { throw new AuthException('Tindakan ini tidak tersedia.',400); }
        if ($db->inTransaction()) { $db->commit(); }
        $_SESSION[$flashKey]=$flash;
        header('Location: '.$destination,true,303); exit;
    }
    if (isset($_GET['file'])) {
        $r=$store->receipt($shop,(string)$_GET['file']);
        if ($r['media_state']!=='ready') { throw new AuthException('Fail asal belum tersedia.',404); }
        $file=$store->query('SELECT mime,file_cipher,file_nonce,file_tag,file_version FROM payment_receipts WHERE business_id=? AND id=?',[$shop,$r['id']])->fetch();
        $ext=['image/jpeg'=>'jpg','image/png'=>'png','application/pdf'=>'pdf'][$file['mime']] ?? null;
        if ($ext===null) { throw new AuthException('Format fail tidak tersedia.',409); }
        $bytes=$seal->open($file['file_cipher'],$file['file_nonce'],$file['file_tag'],(int)$file['file_version']);
        session_write_close();
        header("Content-Security-Policy: default-src 'none'; sandbox");
        header('Content-Type: '.$file['mime']); header('Content-Length: '.strlen($bytes));
        header('Content-Disposition: '.($ext==='pdf'?'attachment':'inline').'; filename="resit-'.$r['public_id'].'.'.$ext.'"');
        echo $bytes; exit;
    }
    $flash=(string)($_SESSION[$flashKey] ?? '');
    unset($_SESSION[$flashKey]);
    if (isset($_GET['r'])) {
        $one=$store->receipt($shop,(string)$_GET['r']);
        $jobs=$store->query('SELECT kind,state FROM receipt_notices WHERE receipt_id=? AND business_id=? ORDER BY id',[$one['id'],$shop])->fetchAll();
    } else {
        $page=max(1,min(100000,(int)($_GET['p'] ?? 1)));
        $filter=(string)($_GET['status'] ?? 'pending');
        if (!isset($states[$filter]) && $filter!=='all') { $filter='pending'; }
        $where=$filter==='all'?'':' AND state=?';
        $rows=$store->query('SELECT public_id,id,buyer_label,order_ref,amount_minor,state,created_at FROM payment_receipts WHERE business_id=?'.$where.' ORDER BY id DESC LIMIT 31 OFFSET '.(30*($page-1)),$where?[$shop,$filter]:[$shop])->fetchAll();
        $more=count($rows)>30;
        $route=$store->query('SELECT phone,verified_at,expires_at,daily FROM receipt_routes WHERE business_id=? AND user_id=?',[$shop,$user])->fetch();
        $reviewers=$owner?$store->query("SELECT u.id,u.name FROM business_users bu JOIN users u ON u.id=bu.user_id WHERE bu.business_id=? AND bu.role IN ('owner','admin') AND u.status='active' ORDER BY u.name",[$shop])->fetchAll():[];
        $digest=$owner?$store->query("SELECT state,created_at FROM receipt_notices WHERE business_id=? AND kind='digest' ORDER BY id DESC LIMIT 1",[$shop])->fetch():null;
    }
    $authorized=true;
} catch (Throwable $e) {
    if (isset($db) && $db->inTransaction()) { $db->rollBack(); }
    http_response_code($e instanceof AuthException?$e->status():($e instanceof MetaCallException?502:500));
    if ($e instanceof PDOException && (int)($e->errorInfo[1] ?? 0)===1062) {
        $e=new AuthException('Nombor penerima ini telah dipautkan kepada akaun lain di kedai anda.',409);
        http_response_code(409);
    }
    $err=$e instanceof AuthException?$e->getMessage():($e instanceof MetaCallException?'Semakan Meta gagal. Cuba lagi selepas menyemak sambungan.':'Permintaan tidak dapat diproses. Buka semula halaman ini.');
}
session_write_close();
?>
<!doctype html>
<html lang="ms">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="theme-color" content="#090917">
    <title>Semakan resit bayaran · BeShare AI OS</title>
    <link rel="icon" type="image/svg+xml" href="../../assets/brand/aurora-v2/beshare-ai-os-favicon.svg">
    <link rel="apple-touch-icon" href="../../assets/brand/aurora-v2/beshare-ai-os-apple-touch-icon.png">
    <link rel="stylesheet" href="../../assets/aurora-app.css?v=20261125-1">
    <link rel="stylesheet" href="../../assets/brand.css?v=20261127-aurora-v2">
    <link rel="stylesheet" href="../resit.css?v=20261201-aurora">
</head>
<body data-aurora="receipt">
<a class="skip-link" href="#semakan">Langkau ke semakan resit</a>
<header class="topbar">
    <a class="bs-brand" href="../index.html" aria-label="BeShare AI OS — laman produk">
        <img class="bs-brand__logo bs-brand__logo--dark" src="../../assets/brand/aurora-v2/beshare-ai-os-logo-dark.svg" width="734" height="219" alt="">
    </a>
    <a class="button secondary" href="../ruang.html#papan"><span aria-hidden="true">←</span> Ruang kerja AI OS</a>
</header>
<main id="semakan">
    <div class="page-heading">
        <?php if ($authorized): ?><p class="shop-name"><?=h($actor['business_name'])?></p><?php endif ?>
        <h1>Semakan <span>resit bayaran</span></h1>
    </div>
    <?php if ($err): ?>
        <section class="card">
            <p class="notice-error" role="alert"><?=h($err)?></p>
            <a class="button primary" href="<?=http_response_code()===401?'../ruang.html#masuk':'resit.php'?>"><?=http_response_code()===401?'Log masuk ke BeShare AI OS':'Kembali ke semakan resit'?></a>
        </section>
    <?php elseif ($authorized): ?>
        <?php if ($flash): ?><p class="message" role="status"><?=h($flash)?></p><?php endif ?>
        <?php if ($one): ?>
            <p class="back"><a class="button secondary" href="resit.php"><span aria-hidden="true">←</span> Senarai resit</a></p>
            <div class="detail-layout">
                <section class="card receipt-summary">
                    <div class="card-heading">
                        <h2>Resit #<?=h($one['id'])?></h2>
                        <span class="status" data-state="<?=h($one['state'])?>"><?=h($states[$one['state']])?></span>
                    </div>
                    <p class="meta"><?=h(receiptTime($one['created_at']))?> MYT</p>
                    <dl>
                        <dt>Pembeli</dt><dd><?=h($one['buyer_label'] ?: 'Nama tidak diberikan')?></dd>
                        <dt>Pesanan</dt><dd><?=h($one['order_ref'] ?: 'Belum dipadankan')?></dd>
                        <dt>Item</dt><dd><?=h($one['summary'] ?: 'Belum diketahui')?></dd>
                        <dt>Jumlah pesanan</dt><dd class="amount"><?=$one['amount_minor']===null?'Belum diketahui':'RM'.h(number_format($one['amount_minor']/100,2))?></dd>
                        <?php if ($one['state']==='confirmed'): ?><dt>Rujukan transaksi</dt><dd><?=h($one['bank_reference'])?></dd><?php endif ?>
                    </dl>
                    <?php if ($one['buyer_note']): ?><p>Petikan permintaan pembeli</p><blockquote><?=h($one['buyer_note'])?></blockquote><?php endif ?>
                    <?php if ($one['media_state']==='ready'): ?>
                        <a class="button primary" target="_blank" rel="noopener" href="?file=<?=h($one['public_id'])?>">Buka resit asal</a>
                    <?php else: ?><p><?=h($mediaLabels[$one['media_state']])?></p><?php endif ?>
                </section>
                <div class="panel-stack">
                <?php if ($one['state']==='pending' || ($one['state']==='clarify' && $one['media_state']==='ready')): ?>
                    <section class="card"><h2>Keputusan semakan</h2>
                        <?php if ($one['media_state']==='ready'): ?>
                            <form method="post"><?=fields('confirm')?><input type="hidden" name="receipt" value="<?=h($one['public_id'])?>">
                                <?php if (!$one['order_ref']): ?>
                                    <label>Nombor pesanan<input required name="ref" maxlength="80"></label>
                                    <label>Item dibeli<input required name="summary" maxlength="480"></label>
                                    <label>Jumlah disemak (RM)<input required name="amount" inputmode="decimal" placeholder="0.00"></label>
                                <?php endif ?>
                                <label>Rujukan transaksi masuk di bank<input required name="bank_reference" maxlength="100"></label>
                                <label class="check"><input required name="bank_checked" type="checkbox">Saya telah padankan pesanan dan resit dengan transaksi masuk dalam akaun bank kedai.</label>
                                <button class="button primary">Sahkan bayaran</button>
                            </form>
                        <?php endif ?>
                        <?php if ($one['state']==='pending'): ?>
                            <form method="post"><?=fields('clarify')?><input type="hidden" name="receipt" value="<?=h($one['public_id'])?>">
                                <button class="button secondary">Minta penjelasan daripada pembeli</button>
                            </form>
                        <?php endif ?>
                    </section>
                <?php endif ?>
                <section class="card"><h2>Penghantaran WhatsApp</h2>
                    <?php foreach ($jobs as $job): ?>
                        <p><?=h($kinds[$job['kind']])?> · <?=h($notices[$job['state']] ?? $job['state'])?></p>
                        <?php if ($job['kind']==='alert' && $one['state']==='pending' && in_array($job['state'],['failed','no_recipient','template_pending','unavailable'],true)): ?>
                            <form method="post"><?=fields('retry')?><input type="hidden" name="receipt" value="<?=h($one['public_id'])?>">
                                <button class="button secondary">Cuba hantar makluman semula</button>
                            </form>
                        <?php endif ?>
                    <?php endforeach ?>
                </section>
                </div>
            </div>
        <?php else: ?>
            <section class="card inbox">
                <h2>Resit pembeli</h2>
                <nav class="filters" aria-label="Tapis status">
                    <?php foreach (['all'=>'Semua']+$states as $key=>$label): ?>
                        <a href="?status=<?=h($key)?>" <?=$key===$filter?'aria-current="page"':''?>><?=h($label)?></a>
                    <?php endforeach ?>
                </nav>
                <?php if (!$rows): ?>
                    <div class="empty"><p>Tiada resit dalam senarai ini.</p></div>
                <?php endif ?>
                <?php foreach (array_slice($rows,0,30) as $r): ?>
                    <a class="receipt-row" href="?r=<?=h($r['public_id'])?>">
                        <span class="row-customer"><strong><?=h($r['buyer_label'] ?: 'Resit #'.$r['id'])?></strong><small><?=h($r['order_ref'] ?: 'Pesanan belum dipadankan')?></small></span>
                        <span class="row-value"><?php if ($r['amount_minor']!==null): ?><strong>RM<?=h(number_format($r['amount_minor']/100,2))?></strong><?php endif ?><small><?=h(receiptTime($r['created_at']))?> MYT</small></span>
                        <span class="status" data-state="<?=h($r['state'])?>"><?=h($states[$r['state']])?></span>
                    </a>
                <?php endforeach ?>
                <?php if ($page>1 || $more): ?>
                    <nav class="pagination" aria-label="Halaman resit">
                        <?php if ($page>1): ?><a class="button secondary" href="?status=<?=h($filter)?>&amp;p=<?=$page-1?>">Sebelumnya</a><?php endif ?>
                        <?php if ($more): ?><a class="button secondary" href="?status=<?=h($filter)?>&amp;p=<?=$page+1?>">Seterusnya</a><?php endif ?>
                    </nav>
                <?php endif ?>
            </section>
            <div class="settings-layout">
                <?php if ($owner): ?>
                    <section class="card"><h2>Tetapan kedai</h2>
                        <form method="post"><?=fields('settings')?>
                            <label class="check"><input type="checkbox" name="enabled" <?=!empty($cfg['enabled'])?'checked':''?>>Aktifkan laporan resit daripada chat pembeli</label>
                            <label>Penerima makluman resit<select name="reviewer">
                                <?php foreach ($reviewers as $u): ?>
                                    <option value="<?=h($u['id'])?>" <?=(int)$u['id']===(int)($cfg['reviewer_id'] ?? $user)?'selected':''?>><?=h($u['name'])?></option>
                                <?php endforeach ?>
                            </select></label>
                            <p>Penerima perlu log masuk dan sahkan nombor WhatsApp sendiri. Pemilik boleh menyemak semua resit kedai ini.</p>
                            <button class="button primary">Simpan tetapan</button>
                        </form>
                    </section>
                <?php endif ?>
                <?php if (!empty($cfg['enabled'])): ?>
                    <section class="card"><h2>Laporan ke WhatsApp saya</h2>
                        <?php if ($route): ?>
                            <p>Nombor berakhir <?=h(substr($route['phone'],-4))?> · <?=$route['verified_at']?'Disahkan':'Menunggu pengesahan'?><?=!empty($route['daily'])?' · Ringkasan harian dipilih':''?></p>
                            <form method="post"><?=fields('unpair')?><button class="button secondary">Hentikan laporan ke nombor ini</button></form>
                        <?php endif ?>
                        <?php if ($connections): ?>
                            <form method="post"><?=fields('pair')?>
                                <label>WhatsApp kedai<select name="connection">
                                    <?php foreach ($connections as $c): ?><option value="<?=h($c['id'])?>"><?=h($c['display_phone'] ?: 'Sambungan '.$c['id'])?></option><?php endforeach ?>
                                </select></label>
                                <label>Nombor penerima saya dengan kod negara<input name="phone" autocomplete="tel" type="tel" placeholder="+60123456789" required></label>
                                <label class="check"><input required type="checkbox" name="consent">Saya bersetuju menerima laporan di nombor ini.</label>
                                <?php if ($owner): ?><label class="check"><input type="checkbox" name="daily">Hantar ringkasan hari sebelumnya mulai 9 pagi waktu Malaysia.</label><?php endif ?>
                                <button class="button primary">Dapatkan kod pengesahan</button>
                            </form>
                        <?php else: ?><p><a href="../ruang.html#sambungan">Sambungkan nombor WhatsApp kedai</a> untuk menerima laporan.</p><?php endif ?>
                        <?php if ($digest): ?><p>Ringkasan terakhir · <?=h(receiptTime($digest['created_at']))?> MYT · <?=h($notices[$digest['state']] ?? $digest['state'])?></p><?php endif ?>
                    </section>
                    <?php if ($owner && $connections): ?>
                        <section class="card template"><h2>Templat laporan WhatsApp</h2>
                            <p>Untuk menerima makluman selepas tempoh perbualan WhatsApp tamat, serahkan templat laporan kedai kepada Meta. Butang yang sama menyemak status permohonan.</p>
                            <form method="post"><?=fields('template')?>
                                <label>Nombor kedai<select name="connection">
                                    <?php foreach ($connections as $c): ?><option value="<?=h($c['id'])?>"><?=h($c['display_phone'] ?: 'Sambungan '.$c['id'])?></option><?php endforeach ?>
                                </select></label>
                                <button class="button secondary">Mohon atau semak templat</button>
                            </form>
                        </section>
                    <?php endif ?>
                <?php endif ?>
            </div>
        <?php endif ?>
    <?php endif ?>
</main>
</body>
</html>
