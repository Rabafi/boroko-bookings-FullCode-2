-- The original Settings page exposes the supported local receipt footer, but
-- the initial local settings seed did not create that key. Leave it empty until
-- the business chooses a message; never invent customer-facing copy.
INSERT INTO bar_local.settings (key, value, version)
VALUES ('receipt_footer', '""'::jsonb, 1)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION bar_local.validate_setting_value(p_key text, p_value jsonb)
RETURNS void LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_text text;
  v_numeric numeric;
BEGIN
  IF p_key = 'business_name' THEN
    IF jsonb_typeof(p_value) <> 'string' OR length(btrim(p_value #>> '{}')) = 0 OR length(p_value #>> '{}') > 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The business name must be a non-empty string of at most 500 characters.');
    END IF;
  ELSIF p_key = 'receipt_footer' THEN
    IF jsonb_typeof(p_value) <> 'string' OR length(p_value #>> '{}') > 500 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The receipt footer must be a string of at most 500 characters.');
    END IF;
  ELSIF p_key = 'receipt_series' THEN
    v_text := p_value #>> '{}';
    IF jsonb_typeof(p_value) <> 'string' OR v_text !~ '^[A-Za-z0-9_-]{1,8}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The receipt series must be 1 to 8 letters, digits, hyphens or underscores.');
    END IF;
  ELSIF p_key = 'currency' THEN
    v_text := p_value #>> '{}';
    IF jsonb_typeof(p_value) <> 'string' OR v_text !~ '^[A-Z]{3}$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'Currency must be a three-letter uppercase ISO code.');
    END IF;
  ELSIF p_key = 'timezone' THEN
    v_text := p_value #>> '{}';
    IF jsonb_typeof(p_value) <> 'string' OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_text) THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The timezone must be a valid IANA timezone name.');
    END IF;
  ELSIF p_key = 'cash_model' THEN
    v_text := p_value #>> '{}';
    IF jsonb_typeof(p_value) <> 'string' OR v_text NOT IN ('shared_drawer', 'personal') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The cash model must be shared_drawer or personal.');
    END IF;
  ELSIF p_key IN ('tax_inclusive', 'allow_negative_stock') THEN
    IF jsonb_typeof(p_value) <> 'boolean' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This setting must be a boolean value.');
    END IF;
  ELSIF p_key IN ('discount_approval_threshold_percent', 'discount_max_percent') THEN
    IF jsonb_typeof(p_value) NOT IN ('number', 'string') THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This discount policy setting must be a number between 0 and 100.');
    END IF;
    IF jsonb_typeof(p_value) = 'string' AND (p_value #>> '{}') !~ '^[0-9]+(\.[0-9]+)?$' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This discount policy setting must be a number between 0 and 100.');
    END IF;
    v_numeric := (p_value #>> '{}')::numeric;
    IF v_numeric < 0 OR v_numeric > 100 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'This discount policy setting must be between 0 and 100 percent.');
    END IF;
  ELSIF p_key = 'default_tax_rate' THEN
    IF jsonb_typeof(p_value) <> 'number' THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The default tax rate must be a number.');
    END IF;
    v_numeric := (p_value #>> '{}')::numeric;
    IF v_numeric < 0 OR v_numeric > 1 THEN
      PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The default tax rate must be between 0 and 1.');
    END IF;
  ELSE
    PERFORM bar_local.raise_business('VALIDATION_FAILED', 'The setting is not recognised.');
  END IF;
END;
$$;
