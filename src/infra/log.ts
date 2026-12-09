import fs from 'node:fs';
import path from 'node:path';
import pino, { type Logger } from 'pino';

/**
 * Logs estruturados em arquivo. Por padrão sem conteúdo sensível: mensagens, briefs
 * e saídas de comando são redigidos (YBYRA_LOG_CONTEUDO=1 desliga a redação).
 */
export function criarLogger(dirLogs: string | null): Logger {
  if (!dirLogs) return pino({ level: 'silent' });
  fs.mkdirSync(dirLogs, { recursive: true });
  const conteudo = process.env['YBYRA_LOG_CONTEUDO'] === '1';
  return pino(
    {
      level: process.env['YBYRA_LOG_NIVEL'] ?? 'info',
      redact: conteudo ? [] : { paths: ['mensagem', 'brief', 'conteudo', 'complemento', 'resposta', 'saida', '*.mensagem', '*.conteudo'], censor: '[omitido]' },
    },
    pino.destination({ dest: path.join(dirLogs, 'ybyra.log'), sync: true, mkdir: true }),
  );
}
