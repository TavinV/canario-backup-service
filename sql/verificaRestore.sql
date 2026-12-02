-- Conferência de um restore do banco canario. Somente leitura.
--
--   psql -d canario -f sql/verificaRestore.sql
--
-- A referência é o último backup_logs de sucesso CONTIDO no dump, que é o do
-- backup anterior (o serviço grava o log depois de gerar o dump).
\pset footer off

\echo '=== 1. Tabelas principais: linhas e dado mais recente (horario de Sao Paulo)'
SELECT 'vendas' AS tabela, count(*) AS linhas, max(criado_em) AT TIME ZONE 'America/Sao_Paulo' AS mais_recente FROM vendas
UNION ALL SELECT 'vendas_02', count(*), max(criado_em) AT TIME ZONE 'America/Sao_Paulo' FROM vendas_02
UNION ALL SELECT 'traders_mesa', count(*), max(criado_em) AT TIME ZONE 'America/Sao_Paulo' FROM traders_mesa
UNION ALL SELECT 'orders_history', count(*), max(received_at) AT TIME ZONE 'America/Sao_Paulo' FROM orders_history
UNION ALL SELECT 'solicitacao_saque', count(*), (max(created_at) AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo' FROM solicitacao_saque;

\echo '=== 2. Contagem de todas as tabelas public x backup anterior'
\echo '    (tabelas_na_referencia tem que ser maior que 0 e sumiram tem que ser 0;'
\echo '     poucas linhas a menos em cache, snapshot e log sao normais)'
\echo '--- referencia usada (se for antiga, a comparacao prova pouco)'
SELECT arquivo, iniciado_em AT TIME ZONE 'America/Sao_Paulo' AS iniciado_sp
FROM backup_logs WHERE status = 'sucesso' ORDER BY id DESC LIMIT 1;

CREATE TEMP TABLE comparacao AS
WITH atual AS (
  SELECT table_name::text AS tabela,
         (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text::bigint AS n
  FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'backup_logs'
), ref AS (
  SELECT e.key AS tabela, e.value::bigint AS n
  FROM (SELECT contagem_tabelas FROM backup_logs WHERE status = 'sucesso' ORDER BY id DESC LIMIT 1) b,
       jsonb_each_text(b.contagem_tabelas) e
)
SELECT tabela, r.n AS backup_anterior, a.n AS restaurado, a.n - r.n AS diferenca
FROM atual a FULL JOIN ref r USING (tabela);

SELECT count(restaurado) AS tabelas_restauradas,
       count(backup_anterior) AS tabelas_na_referencia,
       count(*) FILTER (WHERE restaurado IS NULL) AS sumiram,
       count(*) FILTER (WHERE diferenca < 0) AS com_menos_linhas,
       sum(restaurado) AS linhas_restauradas,
       sum(backup_anterior) AS linhas_referencia
FROM comparacao;

SELECT * FROM comparacao
WHERE tabela IN ('vendas', 'vendas_02', 'traders_mesa', 'orders_history', 'solicitacao_saque')
   OR diferenca < 0 OR restaurado IS NULL
ORDER BY diferenca NULLS FIRST, tabela;

\echo '=== 3. Integridade (indices_invalidos e constraints_nao_validadas tem que ser 0)'
SELECT (SELECT count(*) FROM pg_index WHERE NOT indisvalid) AS indices_invalidos,
       (SELECT count(*) FROM pg_constraint WHERE NOT convalidated) AS constraints_nao_validadas,
       (SELECT count(*) FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog', 'information_schema')) AS indices,
       (SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
          WHERE contype = 'f' AND n.nspname NOT IN ('pg_catalog', 'information_schema')) AS chaves_estrangeiras,
       (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal) AS triggers,
       (SELECT count(*) FROM information_schema.role_table_grants
          WHERE table_schema = 'public' AND grantee NOT IN ('postgres', 'PUBLIC')) AS grants_outras_roles,
       pg_size_pretty(pg_database_size(current_database())) AS tamanho,
       current_setting('TimeZone') AS timezone;
