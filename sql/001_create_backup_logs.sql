-- Tabela de logs dos backups diários do banco canario.
-- Rodar manualmente no banco de produção antes de usar o canario-backup-service.

CREATE TABLE IF NOT EXISTS backup_logs (
    id SERIAL PRIMARY KEY,
    iniciado_em TIMESTAMPTZ NOT NULL,
    finalizado_em TIMESTAMPTZ,
    duracao_segundos NUMERIC(10, 2),
    status VARCHAR(20) NOT NULL, -- 'sucesso' | 'falha'
    arquivo VARCHAR(255),
    drive_file_id VARCHAR(255),
    tamanho_bytes BIGINT,
    contagem_tabelas JSONB, -- {"vendas": 1234, "traders_mesa": 456, ...}
    total_registros BIGINT,
    tabelas_divergentes JSONB, -- tabelas com queda >= 20% vs. o backup anterior, se houver
    mensagem_erro TEXT,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_backup_logs_criado_em ON backup_logs (criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_backup_logs_status ON backup_logs (status);
