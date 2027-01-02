-- Merge the Alibaba Token Plan provider (bailian-coding-plan, alias bcp) into the Qwen Cloud Token
-- Plan provider (qwen-cloud-token-plan, alias qct). Alibaba sells one plan through two consoles.
--
-- Connections and current configuration move. Past requests and usage keep the provider id that
-- they were written with. The old names stay runtime aliases (src/shared/constants/mergedProviders.ts).

-- bailian-coding-plan spoke Anthropic by default and the merged provider speaks OpenAI. A connection
-- with an address of its own keeps the protocol and the exact URL that it was called with: the old
-- provider added /messages, and the merged one would add /v1/messages to an address without a version.
UPDATE provider_connections
SET provider_specific_data = json_set(
  provider_specific_data,
  '$.targetFormat', 'claude',
  '$.baseUrl', (
    SELECT CASE
      WHEN address GLOB '*/v[0-9]' OR address LIKE '%/messages' OR address LIKE '%/apps/anthropic' THEN address
      ELSE address || '/messages'
    END
    FROM (
      SELECT replace(rtrim(trim(json_extract(provider_specific_data, '$.baseUrl')), '/'), '?beta=true', '') AS address
    )
  )
)
WHERE provider = 'bailian-coding-plan'
  AND json_valid(provider_specific_data)
  AND COALESCE(json_extract(provider_specific_data, '$.targetFormat'), '') = ''
  AND COALESCE(trim(json_extract(provider_specific_data, '$.baseUrl')), '') <> ''
  AND rtrim(lower(trim(json_extract(provider_specific_data, '$.baseUrl'))), '/') NOT IN (
    'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic/v1',
    'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic/v1/messages',
    'https://coding.dashscope.aliyuncs.com/apps/anthropic/v1',
    'https://coding.dashscope.aliyuncs.com/apps/anthropic/v1/messages',
    'https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic/v1',
    'https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic/v1/messages',
    'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1',
    'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1/messages'
  );

-- A proxy of the old provider keeps covering its connections, and only those.
INSERT OR IGNORE INTO proxy_assignments (proxy_id, scope, scope_id, position)
SELECT a.proxy_id, 'account', c.id, a.position
FROM proxy_assignments AS a
JOIN provider_connections AS c ON c.provider = 'bailian-coding-plan'
WHERE a.scope = 'provider'
  AND a.scope_id = 'bailian-coding-plan'
  AND NOT EXISTS (
    SELECT 1 FROM proxy_assignments AS own WHERE own.scope = 'account' AND own.scope_id = c.id
  );
INSERT OR IGNORE INTO proxy_scope_rotation (scope, scope_id, strategy, sticky_window_minutes)
SELECT 'account', c.id, r.strategy, r.sticky_window_minutes
FROM proxy_scope_rotation AS r
JOIN provider_connections AS c ON c.provider = 'bailian-coding-plan'
WHERE r.scope = 'provider' AND r.scope_id = 'bailian-coding-plan';
DELETE FROM proxy_assignments WHERE scope = 'provider' AND scope_id = 'bailian-coding-plan';
DELETE FROM proxy_scope_rotation WHERE scope = 'provider' AND scope_id = 'bailian-coding-plan';

-- The proxy settings from before the proxy registry are one map of provider to proxy.
UPDATE key_value
SET value = json_remove(
  CASE
    WHEN json_type(value, '$."qwen-cloud-token-plan"') IS NULL
      THEN json_set(value, '$."qwen-cloud-token-plan"', json(json_extract(value, '$."bailian-coding-plan"')))
    ELSE value
  END,
  '$."bailian-coding-plan"'
)
WHERE namespace = 'proxyConfig'
  AND key = 'providers'
  AND json_valid(value)
  AND json_type(value, '$."bailian-coding-plan"') = 'object';

UPDATE provider_connections
SET provider = 'qwen-cloud-token-plan',
    default_model = CASE
      WHEN default_model LIKE 'bailian-coding-plan/%'
        THEN 'qwen-cloud-token-plan/' || substr(default_model, length('bailian-coding-plan/') + 1)
      WHEN default_model LIKE 'bcp/%' THEN 'qct/' || substr(default_model, length('bcp/') + 1)
      ELSE default_model
    END
WHERE provider = 'bailian-coding-plan';

UPDATE registered_keys SET provider = 'qwen-cloud-token-plan' WHERE provider = 'bailian-coding-plan';
UPDATE provider_plans SET provider = 'qwen-cloud-token-plan' WHERE provider = 'bailian-coding-plan';
UPDATE exclusive_connection_leases SET provider = 'qwen-cloud-token-plan' WHERE provider = 'bailian-coding-plan';
UPDATE persistent_responses SET provider = 'qwen-cloud-token-plan' WHERE provider = 'bailian-coding-plan';
UPDATE quota_snapshots SET provider = 'qwen-cloud-token-plan' WHERE provider = 'bailian-coding-plan';
UPDATE OR IGNORE provider_quota_reset_events SET provider = 'qwen-cloud-token-plan' WHERE provider = 'bailian-coding-plan';
UPDATE group_model_permissions SET provider = 'qwen-cloud-token-plan' WHERE provider = 'bailian-coding-plan';

INSERT OR IGNORE INTO provider_key_limits (provider, max_active_keys, daily_issue_limit, hourly_issue_limit, daily_issued, hourly_issued, last_reset_day, last_reset_hour, updated_at)
SELECT 'qwen-cloud-token-plan', max_active_keys, daily_issue_limit, hourly_issue_limit, daily_issued, hourly_issued, last_reset_day, last_reset_hour, updated_at FROM provider_key_limits WHERE provider = 'bailian-coding-plan';
DELETE FROM provider_key_limits WHERE provider = 'bailian-coding-plan';
INSERT OR IGNORE INTO model_context_overrides (provider, model_id, real_context, source, refreshed_at)
SELECT 'qwen-cloud-token-plan', model_id, real_context, source, refreshed_at FROM model_context_overrides WHERE provider = 'bailian-coding-plan';
DELETE FROM model_context_overrides WHERE provider = 'bailian-coding-plan';
INSERT OR IGNORE INTO model_capability_overrides (provider, model_id, override_key, override_value, refreshed_at)
SELECT 'qwen-cloud-token-plan', model_id, override_key, override_value, refreshed_at FROM model_capability_overrides WHERE provider = 'bailian-coding-plan';
DELETE FROM model_capability_overrides WHERE provider = 'bailian-coding-plan';
INSERT OR IGNORE INTO session_account_affinity (provider, session_key, connection_id, created_at, last_seen_at)
SELECT 'qwen-cloud-token-plan', session_key, connection_id, created_at, last_seen_at FROM session_account_affinity WHERE provider = 'bailian-coding-plan';
DELETE FROM session_account_affinity WHERE provider = 'bailian-coding-plan';

DELETE FROM upstream_proxy_config
WHERE provider_id = 'bailian-coding-plan'
  AND EXISTS (SELECT 1 FROM upstream_proxy_config AS kept WHERE kept.provider_id = 'qwen-cloud-token-plan');
UPDATE upstream_proxy_config SET provider_id = 'qwen-cloud-token-plan' WHERE provider_id = 'bailian-coding-plan';

-- Learned or discovered again on the next request or model sync.
DELETE FROM combo_adaptation_state WHERE provider_id = 'bailian-coding-plan';
DELETE FROM tier_assignments WHERE provider = 'bailian-coding-plan';
DELETE FROM model_availability_evidence WHERE provider_id = 'bailian-coding-plan';
DELETE FROM model_availability_requests WHERE provider_id = 'bailian-coding-plan';

-- Lists and maps that both providers have are merged. An entry in both keeps the existing value.
UPDATE key_value
SET value = (
  SELECT json_group_array(json(entry))
  FROM (
    SELECT value AS entry FROM json_each(key_value.value)
    UNION ALL
    SELECT moved.value
    FROM key_value AS source, json_each(source.value) AS moved
    WHERE source.namespace = key_value.namespace
      AND source.key = 'bailian-coding-plan'
      AND NOT EXISTS (
        SELECT 1 FROM json_each(key_value.value) AS own
        WHERE json_extract(own.value, '$.id') = json_extract(moved.value, '$.id')
      )
  )
)
WHERE namespace IN ('customModels', 'modelCompatOverrides')
  AND key = 'qwen-cloud-token-plan'
  AND json_valid(value)
  AND json_type(value) = 'array'
  AND EXISTS (
    SELECT 1 FROM key_value AS source
    WHERE source.namespace = key_value.namespace
      AND source.key = 'bailian-coding-plan'
      AND json_valid(source.value)
      AND json_type(source.value) = 'array'
  );
-- The pricing page saves its prices under the alias.
UPDATE key_value
SET value = (
  SELECT json_group_object(name, CASE WHEN type IN ('object', 'array') THEN json(entry) ELSE entry END)
  FROM (
    SELECT key AS name, type, value AS entry FROM json_each(key_value.value)
    UNION ALL
    SELECT moved.key, moved.type, moved.value
    FROM key_value AS source, json_each(source.value) AS moved
    WHERE source.namespace = key_value.namespace
      AND source.key = CASE key_value.key WHEN 'qct' THEN 'bcp' ELSE 'bailian-coding-plan' END
      AND NOT EXISTS (
        SELECT 1 FROM json_each(key_value.value) AS own WHERE own.key = moved.key
      )
  )
)
WHERE namespace IN ('providerAliases', 'pricing')
  AND key IN ('qwen-cloud-token-plan', 'qct')
  AND json_valid(value)
  AND json_type(value) = 'object'
  AND EXISTS (
    SELECT 1 FROM key_value AS source
    WHERE source.namespace = key_value.namespace
      AND source.key = CASE key_value.key WHEN 'qct' THEN 'bcp' ELSE 'bailian-coding-plan' END
      AND json_valid(source.value)
      AND json_type(source.value) = 'object'
  );

INSERT OR IGNORE INTO key_value (namespace, key, value)
SELECT namespace, CASE key WHEN 'bcp' THEN 'qct' ELSE 'qwen-cloud-token-plan' END, value
FROM key_value
WHERE key IN ('bailian-coding-plan', 'bcp')
  AND namespace IN ('customModels', 'modelCompatOverrides', 'providerAliases', 'pricing');
DELETE FROM key_value
WHERE key IN ('bailian-coding-plan', 'bcp')
  AND namespace IN ('customModels', 'modelCompatOverrides', 'providerAliases', 'pricing');

INSERT OR IGNORE INTO key_value (namespace, key, value)
SELECT namespace, 'qwen-cloud-token-plan:' || substr(key, length('bailian-coding-plan:') + 1), value
FROM key_value
WHERE namespace = 'syncedAvailableModels' AND key LIKE 'bailian-coding-plan:%';
DELETE FROM key_value
WHERE namespace = 'syncedAvailableModels' AND key LIKE 'bailian-coding-plan:%';

UPDATE key_value
SET value = replace(replace(value, '"bailian-coding-plan/', '"qwen-cloud-token-plan/'), '"bcp/', '"qct/')
WHERE namespace = 'modelAliases' AND (value LIKE '%"bailian-coding-plan/%' OR value LIKE '%"bcp/%');

UPDATE key_value
SET value = json_remove(
  CASE
    WHEN json_type(value, '$."qwen-cloud-token-plan"') IS NULL
      THEN json_set(value, '$."qwen-cloud-token-plan"', json(json_extract(value, '$."bailian-coding-plan"')))
    ELSE value
  END,
  '$."bailian-coding-plan"'
)
WHERE namespace = 'settings'
  AND key = 'providerStrategies'
  AND json_valid(value)
  AND json_type(value, '$."bailian-coding-plan"') = 'object';

UPDATE combos
SET data = replace(
  replace(
    replace(
      replace(
        replace(replace(data, '"bailian-coding-plan/', '"qwen-cloud-token-plan/'), '"bcp/', '"qct/'),
        '"provider":"bailian-coding-plan"', '"provider":"qwen-cloud-token-plan"'
      ),
      '"provider": "bailian-coding-plan"', '"provider": "qwen-cloud-token-plan"'
    ),
    '"providerId":"bailian-coding-plan"', '"providerId":"qwen-cloud-token-plan"'
  ),
  '"providerId": "bailian-coding-plan"', '"providerId": "qwen-cloud-token-plan"'
)
WHERE data LIKE '%bailian-coding-plan%' OR data LIKE '%"bcp/%';

-- Rules that name the provider, or the provider in front of a model. The model lists of API keys
-- need no change: parseAllowedModels() reads the old prefixes as the new ones.
UPDATE relay_tokens
SET allowed_models = replace(replace(allowed_models, '"bailian-coding-plan/', '"qwen-cloud-token-plan/'), '"bcp/', '"qct/')
WHERE allowed_models LIKE '%"bailian-coding-plan/%' OR allowed_models LIKE '%"bcp/%';
UPDATE group_model_permissions
SET model_pattern = 'qwen-cloud-token-plan/' || substr(model_pattern, instr(model_pattern, '/') + 1)
WHERE model_pattern LIKE 'bailian-coding-plan/%' OR model_pattern LIKE 'bcp/%';
UPDATE reasoning_routing_rules
SET model_pattern = 'qwen-cloud-token-plan/' || substr(model_pattern, instr(model_pattern, '/') + 1)
WHERE model_pattern LIKE 'bailian-coding-plan/%' OR model_pattern LIKE 'bcp/%';
UPDATE reasoning_routing_rules
SET target_model = 'qwen-cloud-token-plan/' || substr(target_model, instr(target_model, '/') + 1)
WHERE target_model LIKE 'bailian-coding-plan/%' OR target_model LIKE 'bcp/%';
UPDATE proxy_subscriptions
SET rule_providers = replace(rule_providers, '"bailian-coding-plan"', '"qwen-cloud-token-plan"')
WHERE rule_providers LIKE '%"bailian-coding-plan"%';
UPDATE api_key_self_service_settings
SET shared_quota_providers = replace(shared_quota_providers, '"bailian-coding-plan"', '"qwen-cloud-token-plan"')
WHERE shared_quota_providers LIKE '%"bailian-coding-plan"%';
UPDATE key_templates
SET policy = replace(
  replace(policy, '"modelPattern":"bailian-coding-plan/', '"modelPattern":"qwen-cloud-token-plan/'),
  '"modelPattern":"bcp/', '"modelPattern":"qwen-cloud-token-plan/'
)
WHERE policy LIKE '%"modelPattern":"bailian-coding-plan/%' OR policy LIKE '%"modelPattern":"bcp/%';

-- Token limits, whose counter goes with their id. A limit that already exists under the new name
-- stays as it is, and the old one keeps its old name next to it: src/lib/db/tokenLimits.ts applies
-- both to the merged provider.
UPDATE OR IGNORE api_key_token_limits
SET scope_value = 'qwen-cloud-token-plan'
WHERE scope_type = 'provider' AND scope_value = 'bailian-coding-plan';
UPDATE OR IGNORE api_key_token_limits
SET scope_value = 'qwen-cloud-token-plan/' || substr(scope_value, instr(scope_value, '/') + 1)
WHERE scope_type = 'model'
  AND (scope_value LIKE 'bailian-coding-plan/%' OR scope_value LIKE 'bcp/%');
