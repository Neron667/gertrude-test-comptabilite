CREATE TABLE IF NOT EXISTS promo_codes (
    id             SERIAL PRIMARY KEY,
    code           VARCHAR(50)    UNIQUE NOT NULL,
    discount_type  VARCHAR(10)    NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
    discount_value NUMERIC(10,2)  NOT NULL,
    max_uses       INTEGER        DEFAULT NULL,
    uses_count     INTEGER        NOT NULL DEFAULT 0,
    expires_at     TIMESTAMP      DEFAULT NULL,
    actif          BOOLEAN        NOT NULL DEFAULT true,
    created_at     TIMESTAMP      NOT NULL DEFAULT NOW()
);
