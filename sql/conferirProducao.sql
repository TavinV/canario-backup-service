-- Rodar em PRODUÇÃO (somente leitura). Registra o que o dump não leva e as
-- contagens dos últimos backups.

-- 1. Configuração do servidor que um servidor novo precisa repetir.
--    TimeZone com source = 'client' (comum no DBeaver) é o fuso do SEU computador,
--    não o do servidor: nesse caso vale a segunda consulta, que exige superusuário.
SELECT name, setting, source
FROM pg_settings
WHERE name IN ('server_version', 'TimeZone', 'wal_level', 'max_wal_senders',
               'max_replication_slots', 'archive_mode', 'max_wal_size', 'shared_buffers')
ORDER BY name;

SELECT name, setting, sourcefile
FROM pg_file_settings
WHERE lower(name) = 'timezone';

-- 2. Usuários do banco (o pg_dump não leva nenhum)
SELECT rolname, rolcanlogin, rolsuper, rolreplication
FROM pg_roles
WHERE rolname !~ '^pg_'
ORDER BY rolname;

-- 3. Ajustes por banco ou por usuário (ALTER DATABASE/ROLE ... SET), também fora do dump
SELECT d.datname, r.rolname, s.setconfig
FROM pg_db_role_setting s
LEFT JOIN pg_database d ON d.oid = s.setdatabase
LEFT JOIN pg_roles r ON r.oid = s.setrole;

-- 4. Bancos que existem nesta instância (o backup só copia o canario)
SELECT datname, pg_size_pretty(pg_database_size(datname)) AS tamanho
FROM pg_database
WHERE NOT datistemplate
ORDER BY datname;

-- 5. Contagens gravadas pelos últimos backups (comparar com sql/verificaRestore.sql).
--    Usar a linha cujo arquivo é o dump restaurado. A contagem é feita minutos
--    depois do dump, então pode ter algumas linhas a mais que o restaurado.
SELECT iniciado_em AT TIME ZONE 'America/Sao_Paulo' AS iniciado_sp, arquivo,
       contagem_tabelas ->> 'vendas' AS vendas,
       contagem_tabelas ->> 'vendas_02' AS vendas_02,
       contagem_tabelas ->> 'traders_mesa' AS traders_mesa,
       contagem_tabelas ->> 'orders_history' AS orders_history,
       contagem_tabelas ->> 'solicitacao_saque' AS solicitacao_saque
FROM backup_logs
WHERE status = 'sucesso'
ORDER BY id DESC
LIMIT 5;
