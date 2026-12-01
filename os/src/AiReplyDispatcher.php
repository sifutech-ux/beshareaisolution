<?php
declare(strict_types=1);

namespace BesharOs;

use PDO;
use Throwable;

/** Bounded round-robin dispatch across authenticated tenant queues. */
final class AiReplyDispatcher
{
    private const LOCK = 'beshare_ai_dispatch_all';

    public function __construct(private PDO $pdo, private bool $followups = false, private bool $receipts = false) {}

    /** Read-only: no lease, cursor update, queue claim, or provider call. */
    public function inspect(int $businessLimit = 20): array
    {
        $this->bounds($businessLimit, 1);
        $cursor = $this->cursor();
        $query = $this->pdo->query('SELECT COUNT(*) FROM businesses b ' . $this->eligible());
        return [
            'candidate_businesses' => (int) $query->fetchColumn(),
            'last_business_id' => $cursor,
            'next_businesses' => $this->candidates($cursor, $businessLimit),
        ];
    }

    /**
     * The callback receives business ID, event limit, and a wall-time
     * deadline. A worker finishes its current provider operation before stopping.
     */
    public function run(callable $process, int $businessLimit = 20, int $eventLimit = 10, float $budgetSeconds = 50.0, bool $watch = false): array
    {
        $this->bounds($businessLimit, $eventLimit);
        if ($budgetSeconds < 1 || $budgetSeconds > 300 || $this->pdo->inTransaction()) {
            throw new AuthException('Had pemprosesan AI tidak sah.', 400);
        }
        $result = ['mode' => 'processed', 'businesses' => 0, 'busy_businesses' => 0,
            'failed_businesses' => 0, 'archived' => 0, 'generated' => 0, 'sent' => 0,
            'handoff' => 0, 'unknown' => 0, 'skipped' => 0, 'failed' => 0,
            'statuses' => 0, 'recovered' => 0];
        $deadline = microtime(true) + $budgetSeconds;
        // A provider call may finish just after the next cron starts. Share that
        // slot's budget with the lock wait instead of losing the entire slot.
        $lock = $this->pdo->prepare('SELECT GET_LOCK(?, ?)');
        $lock->execute([self::LOCK, $watch ? (int) $budgetSeconds : 0]);
        if ((int) $lock->fetchColumn() !== 1) {
            $result['mode'] = 'busy';
            return $result;
        }
        try {
            $cursor = $this->cursor();
            $remaining = $businessLimit;
            do {
                $ids = $this->candidates($cursor, $remaining);
                foreach ($ids as $businessId) {
                    if (microtime(true) >= $deadline) { break; }
                    try {
                        $counts = $process($businessId, $eventLimit, $deadline);
                        if (!is_array($counts)) { throw new \RuntimeException('invalid_worker_result'); }
                        $result['businesses']++;
                        if (($counts['mode'] ?? '') === 'busy') { $result['busy_businesses']++; }
                        foreach (['archived', 'generated', 'sent', 'handoff', 'unknown', 'skipped', 'failed', 'statuses', 'recovered'] as $key) {
                            if (is_int($counts[$key] ?? null) && $counts[$key] >= 0) { $result[$key] += $counts[$key]; }
                        }
                    } catch (Throwable) {
                        // A broken tenant must not prevent other customers receiving
                        // their own scheduled work. The worker retains uncertain sends.
                        $result['failed_businesses']++;
                    }
                    if ($this->pdo->inTransaction()) { $this->pdo->rollBack(); }
                    $saveCursor = $this->pdo->prepare("UPDATE ai_reply_dispatch_state SET last_business_id=?,updated_at=UTC_TIMESTAMP() WHERE name='all'");
                    $saveCursor->execute([$businessId]);
                    $cursor = $businessId;
                    $remaining--;
                }
                // Poll inside this cron slot. Keep the same deadline and visit cap
                // across all passes, including busy and failed tenants.
                $left = $deadline - microtime(true);
                if (!$watch || $remaining === 0 || $left <= 0 || $result['failed_businesses'] > 0) { break; }
                usleep((int) (min(2.0, $left) * 1000000));
            } while (microtime(true) < $deadline);
        } finally {
            if ($this->pdo->inTransaction()) { $this->pdo->rollBack(); }
            $release = $this->pdo->prepare('SELECT RELEASE_LOCK(?)');
            $release->execute([self::LOCK]);
        }
        return $result;
    }

    // Suspended businesses and disabled owners still need interrupted-send
    // recovery and delivery receipts. Only the worker can authorize sending.
    private const ELIGIBLE = "WHERE (EXISTS (SELECT 1 FROM webhook_events e WHERE e.business_id=b.id
            AND e.status='accepted' AND e.event_kind IN ('message','status'))
            OR EXISTS (SELECT 1 FROM ai_reply_jobs j WHERE j.business_id=b.id
                AND j.status IN ('generating','generated','sending')
                AND (j.locked_until IS NULL OR j.locked_until<=UTC_TIMESTAMP())))";

    private function eligible(): string
    {
        return self::ELIGIBLE . ($this->followups ? " OR EXISTS (SELECT 1 FROM ai_followups f
            WHERE f.business_id=b.id AND f.status='scheduled' AND f.due_at<=UTC_TIMESTAMP())" : '') . ($this->receipts ? " OR EXISTS (
            SELECT 1 FROM receipt_settings rs WHERE rs.business_id=b.id AND rs.enabled=1 AND b.status='active' AND (
            EXISTS (SELECT 1 FROM receipt_notices n WHERE n.business_id=b.id AND (n.state='pending' OR (n.state='sending' AND n.changed_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 5 MINUTE))))
            OR EXISTS (SELECT 1 FROM payment_receipts r WHERE r.business_id=b.id AND r.media_state='waiting' AND r.retry_at<=UTC_TIMESTAMP())
            OR EXISTS (SELECT 1 FROM receipt_routes rr WHERE rr.business_id=b.id AND rr.user_id=b.owner_user_id AND rr.verified_at IS NOT NULL
                AND rr.daily=1 AND HOUR(DATE_ADD(UTC_TIMESTAMP(),INTERVAL 8 HOUR))>=9 AND (rr.digest_day IS NULL OR rr.digest_day<DATE(DATE_SUB(UTC_TIMESTAMP(),INTERVAL 16 HOUR))))))" : '');
    }

    private function candidates(int $cursor, int $limit): array
    {
        $query = $this->pdo->prepare('SELECT b.id FROM businesses b ' . $this->eligible()
            . ' ORDER BY (b.id<=?),b.id LIMIT ' . $limit);
        $query->execute([$cursor]);
        return array_map('intval', $query->fetchAll(PDO::FETCH_COLUMN));
    }

    private function cursor(): int
    {
        $value = $this->pdo->query("SELECT last_business_id FROM ai_reply_dispatch_state WHERE name='all'")->fetchColumn();
        if ($value === false || !is_numeric($value) || (int) $value < 0) {
            throw new AuthException('Keadaan pemprosesan AI belum tersedia.', 409);
        }
        return (int) $value;
    }

    private function bounds(int $businessLimit, int $eventLimit): void
    {
        if ($businessLimit < 1 || $businessLimit > 100 || $eventLimit < 1 || $eventLimit > 50) {
            throw new AuthException('Had pemprosesan AI tidak sah.', 400);
        }
    }
}
