CREATE TABLE IF NOT EXISTS receipt_settings (
 business_id BIGINT UNSIGNED PRIMARY KEY, reviewer_id BIGINT UNSIGNED NOT NULL,
 enabled BOOLEAN NOT NULL DEFAULT FALSE, changed_at DATETIME NOT NULL,
 FOREIGN KEY (business_id) REFERENCES businesses(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS receipt_routes (
 business_id BIGINT UNSIGNED NOT NULL, user_id BIGINT UNSIGNED NOT NULL, connection_id BIGINT UNSIGNED NOT NULL,
 phone VARCHAR(16) NOT NULL, challenge_hash CHAR(64), expires_at DATETIME, verified_at DATETIME,
 daily BOOLEAN NOT NULL DEFAULT FALSE, digest_day DATE,
 PRIMARY KEY (business_id,user_id), UNIQUE KEY receipt_destination (business_id,connection_id,phone),
 FOREIGN KEY (business_id,connection_id) REFERENCES whatsapp_connections(business_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS payment_receipts (
 id BIGINT UNSIGNED PRIMARY KEY, public_id CHAR(24) CHARACTER SET ascii NOT NULL UNIQUE,
 business_id BIGINT UNSIGNED NOT NULL, connection_id BIGINT UNSIGNED NOT NULL, conversation_id BIGINT UNSIGNED NOT NULL,
 buyer_label VARCHAR(100) NOT NULL DEFAULT '', provider_media_id VARCHAR(32) CHARACTER SET ascii NOT NULL, proof_hash CHAR(64) CHARACTER SET ascii NOT NULL, buyer_note VARCHAR(500) NOT NULL DEFAULT '',
 UNIQUE KEY receipt_thread_hash (business_id,conversation_id,proof_hash),
 summary VARCHAR(500) NOT NULL, amount_minor BIGINT UNSIGNED, order_ref VARCHAR(80),
 bank_reference VARCHAR(100), UNIQUE KEY receipt_paid_transaction (business_id,bank_reference),
 confirmed_ref VARCHAR(80), UNIQUE KEY receipt_paid_order (business_id,confirmed_ref),
 media_state VARCHAR(12) NOT NULL DEFAULT 'waiting', media_attempts SMALLINT NOT NULL DEFAULT 0, retry_at DATETIME NOT NULL,
 file_cipher MEDIUMBLOB, file_nonce BINARY(12), file_tag BINARY(16), file_version SMALLINT, mime VARCHAR(32),
 state VARCHAR(12) NOT NULL DEFAULT 'pending', reviewed_by BIGINT UNSIGNED, reviewed_at DATETIME,
 created_at DATETIME NOT NULL,
 KEY receipt_list (business_id,state,id), KEY receipt_media (business_id,media_state,retry_at),
 FOREIGN KEY (business_id,conversation_id) REFERENCES ai_conversations(business_id,id),
 FOREIGN KEY (business_id,connection_id) REFERENCES whatsapp_connections(business_id,id),
 FOREIGN KEY (id) REFERENCES webhook_events(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS receipt_notices (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, business_id BIGINT UNSIGNED NOT NULL,
 receipt_id BIGINT UNSIGNED, kind VARCHAR(16) NOT NULL, dispatch_key VARCHAR(90) NOT NULL,
 state VARCHAR(16) NOT NULL DEFAULT 'pending', created_at DATETIME NOT NULL, changed_at DATETIME NOT NULL,
 UNIQUE KEY receipt_dispatch (business_id,dispatch_key), KEY receipt_jobs (business_id,state,id),
 FOREIGN KEY (receipt_id) REFERENCES payment_receipts(id), FOREIGN KEY (business_id) REFERENCES businesses(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
