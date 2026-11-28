/**
 * Os arquivos que o SITE mostra direto da API: a mídia do modelo e a mídia da
 * conversa, em `<img>`, `<video>` e `<audio>`.
 *
 * O `helmet()` padrão manda `Cross-Origin-Resource-Policy: same-origin` em toda
 * resposta. O site (`cast.…`) e a API (`castapi.…`) são ORIGENS diferentes, e o
 * navegador descarta a resposta antes de olhar o conteúdo: a imagem aparecia
 * quebrada na prévia do modelo e a foto da conversa virava "não está mais
 * disponível", com o arquivo guardado e a sessão válida (ERR-060).
 *
 * A saída é `same-site`, e só nas rotas de arquivo: o nosso site embute, o site
 * dos outros continua barrado, e o resto da API segue `same-origin`. O cookie da
 * sessão é `SameSite=Lax`, então página de fora nem o levaria.
 *
 * O cabeçalho é posto ANTES da autenticação: assim a recusa (401) também sai com
 * ele, e dá para conferir em produção sem login.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';

const UUID = '[0-9a-f-]{36}';
const ROTAS_DE_ARQUIVO = [
  new RegExp(`^/api/v1/midia/${UUID}/?$`, 'i'),
  new RegExp(`^/api/v1/conversas/${UUID}/mensagens/${UUID}/midia/?$`, 'i'),
];

export function ehRotaDeArquivo(caminho: string): boolean {
  return ROTAS_DE_ARQUIVO.some((r) => r.test(caminho));
}

export function arquivoParaOSite(req: Request, res: Response, next: NextFunction): void {
  if (ehRotaDeArquivo(req.path)) res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  next();
}

/** Os cabeçalhos de segurança da API, na ordem certa. Um lugar só: o `main.ts` e o teste usam este. */
export function cabecalhosDeSeguranca(app: Pick<NestExpressApplication, 'use'>): void {
  app.use(helmet());
  app.use(arquivoParaOSite);
}

/**
 * A faixa pedida em `Range: bytes=a-b`, já recortada ao tamanho do arquivo.
 * `null` = sem faixa (ou de um jeito que não tratamos): vai o arquivo inteiro.
 * `'invalida'` = a faixa começa depois do fim.
 */
export function faixaPedida(cabecalho: string | undefined, total: number): { de: number; ate: number } | 'invalida' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec((cabecalho ?? '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  // `bytes=-500`: os últimos 500.
  if (!m[1]) {
    const ultimos = Number(m[2]);
    if (ultimos <= 0) return 'invalida';
    return { de: Math.max(0, total - ultimos), ate: total - 1 };
  }
  const de = Number(m[1]);
  const ate = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
  if (de >= total || ate < de) return 'invalida';
  return { de, ate };
}

/**
 * Entrega os bytes respeitando a faixa pedida. O `<video>` do iPhone pede o
 * arquivo em pedaços e não toca se a resposta ignorar o `Range`.
 */
export function enviarBytes(req: Pick<Request, 'headers'>, res: Response, conteudo: Buffer): void {
  res.setHeader('Accept-Ranges', 'bytes');
  const faixa = faixaPedida(req.headers.range, conteudo.length);
  if (faixa === 'invalida') {
    res.setHeader('Content-Range', `bytes */${conteudo.length}`);
    res.status(416).end();
    return;
  }
  if (!faixa) {
    res.send(conteudo);
    return;
  }
  res.status(206);
  res.setHeader('Content-Range', `bytes ${faixa.de}-${faixa.ate}/${conteudo.length}`);
  res.send(conteudo.subarray(faixa.de, faixa.ate + 1));
}
