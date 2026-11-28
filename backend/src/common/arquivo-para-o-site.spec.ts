/**
 * Os cabeçalhos das rotas de arquivo, pela porta HTTP de verdade (Express +
 * helmet, como o `main.ts` monta).
 *
 * O defeito (ERR-060) não aparecia em teste nenhum porque ninguém olhava a
 * RESPOSTA: o arquivo saía certo, e era o navegador que o descartava pelo
 * `Cross-Origin-Resource-Policy: same-origin`.
 */
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { cabecalhosDeSeguranca, ehRotaDeArquivo, enviarBytes, faixaPedida } from './arquivo-para-o-site';

const ID = '11111111-1111-4111-8111-111111111111';
const OUTRO = '22222222-2222-4222-8222-222222222222';
const ARQUIVO = Buffer.from('0123456789');

describe('rotas de arquivo', () => {
  let servidor: http.Server;
  let base: string;

  beforeAll(async () => {
    const app = express();
    cabecalhosDeSeguranca(app as never);
    // Como a autenticação: recusa sem cookie, depois dos cabeçalhos.
    app.use((req, res, next) => (req.headers.cookie ? next() : void res.status(401).json({ mensagem: 'Entre de novo.' })));
    app.get('/api/v1/midia/:id', (req, res) => enviarBytes(req, res.type('video/mp4'), ARQUIVO));
    app.use((_req, res) => void res.json({}));
    servidor = app.listen(0, '127.0.0.1');
    await new Promise((r) => servidor.once('listening', r));
    base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => servidor.close(r)));

  const pedir = (caminho: string, headers: Record<string, string> = { cookie: 'sessao=x' }) => fetch(base + caminho, { headers });
  const politica = async (caminho: string, headers?: Record<string, string>) =>
    (await pedir(caminho, headers)).headers.get('cross-origin-resource-policy');

  it.each([`/api/v1/midia/${ID}`, `/api/v1/conversas/${ID}/mensagens/${OUTRO}/midia`])(
    '%s: o nosso site pode embutir (same-site)',
    async (caminho) => {
      expect(await politica(caminho)).toBe('same-site');
    },
  );

  it('a recusa sem login também sai com o cabeçalho: dá para conferir em produção sem sessão', async () => {
    const r = await pedir(`/api/v1/midia/${ID}`, {});
    expect(r.status).toBe(401);
    expect(r.headers.get('cross-origin-resource-policy')).toBe('same-site');
  });

  it.each(['/api/v1/midia', '/api/v1/campanhas', `/api/v1/conversas/${ID}`, `/api/v1/conversas/${ID}/mensagens`, `/api/v1/midia/${ID}/outra`, '/api/v1/midia/..%2Fconta'])(
    '%s: o resto da API segue same-origin',
    async (caminho) => {
      expect(await politica(caminho)).toBe('same-origin');
    },
  );

  it('os outros cabeçalhos do helmet continuam', async () => {
    const r = await pedir(`/api/v1/midia/${ID}`);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
  });

  it('sem Range vai o arquivo inteiro, dizendo que aceita pedaços', async () => {
    const r = await pedir(`/api/v1/midia/${ID}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('accept-ranges')).toBe('bytes');
    expect(await r.text()).toBe('0123456789');
  });

  it.each([
    ['bytes=0-1', '01', 'bytes 0-1/10'], // o primeiro pedido do iPhone
    ['bytes=4-', '456789', 'bytes 4-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
    ['bytes=8-99', '89', 'bytes 8-9/10'],
  ])('Range %s: 206 com o pedaço', async (range, corpo, faixa) => {
    const r = await pedir(`/api/v1/midia/${ID}`, { cookie: 'sessao=x', range });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe(faixa);
    expect(await r.text()).toBe(corpo);
  });

  it('Range depois do fim: 416 com o tamanho', async () => {
    const r = await pedir(`/api/v1/midia/${ID}`, { cookie: 'sessao=x', range: 'bytes=10-' });
    expect(r.status).toBe(416);
    expect(r.headers.get('content-range')).toBe('bytes */10');
  });
});

describe('regras soltas', () => {
  it('a rota é reconhecida pelo caminho inteiro', () => {
    expect(ehRotaDeArquivo(`/api/v1/midia/${ID}/`)).toBe(true);
    expect(ehRotaDeArquivo(`/x/api/v1/midia/${ID}`)).toBe(false);
  });

  it('faixa de um jeito que não tratamos: arquivo inteiro', () => {
    for (const r of [undefined, '', 'bytes=-', 'bytes=0-1,4-5', 'linhas=0-1']) expect(faixaPedida(r, 10)).toBeNull();
    expect(faixaPedida('bytes=5-2', 10)).toBe('invalida');
    expect(faixaPedida('bytes=-0', 10)).toBe('invalida');
  });
});
