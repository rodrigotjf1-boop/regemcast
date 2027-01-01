import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { conferirAviso, problemaDaProposta } from '../../dms/integracao-dms';

/**
 * Só para os testes: a porta do Mister no Regem, de mentira, num servidor HTTP de verdade. Confere a assinatura e o
 * corpo como o Regem confere, e responde o que o teste mandar.
 */
export const LETRAS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
export const LIGACAO = `dms_lg_regem_${LETRAS}_r5T6u7`;
export const SEGREDO = `whsec_${Buffer.from(LETRAS, 'base64url').toString('base64')}`;
export const EMPRESA = '00000000-0000-4000-8000-00000000e001';

export type Chegou = { rota: 'propostas' | 'encerrar'; corpo: any; token: string; ligacao: string };
export type Resposta = { status: number; corpo?: unknown; cabecalhos?: Record<string, string> };
type ComoResponder = Resposta | 'cai' | undefined;

const ROTAS: Readonly<Record<string, Chegou['rota']>> = { 'mister/propostas': 'propostas', 'mister/propostas/encerrar': 'encerrar' };

export class RegemDoMister {
  /** Tudo o que chegou, na ordem. */
  chegou: Chegou[] = [];
  /** O que o Regem recusaria: o teste exige que fique vazio. */
  tortos: string[] = [];
  /** A resposta de cada rota: `'cai'` derruba a conexão; sem resposta, a certa. */
  responder: Partial<Record<Chegou['rota'], (c: Chegou) => ComoResponder | Promise<ComoResponder>>> = {};
  agora: () => Date = () => new Date();
  private servidor?: Server;

  async subir(): Promise<void> {
    this.servidor = createServer((req, res) => {
      const partes: Buffer[] = [];
      req.on('data', (b: Buffer) => partes.push(b));
      req.on('end', () => {
        void this.atender(req.url ?? '', req.headers, Buffer.concat(partes).toString('utf8')).then((r) => {
          if (r === 'cai') {
            req.socket.destroy();
            return;
          }
          res.writeHead(r.status, { 'content-type': 'application/json', ...r.cabecalhos });
          res.end(JSON.stringify(r.corpo ?? {}));
        });
      });
    });
    await new Promise<void>((ok) => this.servidor!.listen(0, '127.0.0.1', () => ok()));
  }

  async descer(): Promise<void> {
    this.servidor?.closeAllConnections();
    await new Promise<void>((ok) => this.servidor?.close(() => ok()));
  }

  /** A API, com o `/api/v1` (é o que vai em `REGEM_API_URL`). */
  get api(): string {
    return `http://127.0.0.1:${(this.servidor!.address() as AddressInfo).port}/api/v1`;
  }

  /** O que chegou, na forma curta que os testes leem. */
  envios(): string[] {
    return this.chegou.map((c) => (c.rota === 'encerrar' ? `encerrar ${c.corpo.motivo}` : 'aviso'));
  }

  private async atender(url: string, cabecalhos: IncomingHttpHeaders, texto: string): Promise<Resposta | 'cai'> {
    const rota = ROTAS[url.replace('/api/v1/integracao/', '')];
    if (!rota) {
      this.tortos.push(`rota ${url}`);
      return { status: 404 };
    }
    const c: Chegou = { rota, corpo: JSON.parse(texto), token: String(cabecalhos.authorization), ligacao: String(cabecalhos['dms-ligacao']) };
    this.conferir(c, cabecalhos, texto);
    this.chegou.push(c);
    return (await this.responder[rota]?.(c)) ?? { status: 200, corpo: rota === 'encerrar' ? { encerrada: true } : { id: 'p1', situacao: 'aberta' } };
  }

  private conferir(c: Chegou, cabecalhos: IncomingHttpHeaders, texto: string): void {
    const segredo = `whsec_${Buffer.from(c.ligacao.slice('dms_lg_regem_'.length, -7), 'base64url').toString('base64')}`;
    const cab = {
      'webhook-id': String(cabecalhos['webhook-id']),
      'webhook-timestamp': String(cabecalhos['webhook-timestamp']),
      'webhook-signature': String(cabecalhos['webhook-signature']),
    };
    if (!conferirAviso(segredo, cab, texto, this.agora())) this.tortos.push('a assinatura não confere');
    if (c.rota !== 'propostas') return;
    const problema = problemaDaProposta(c.corpo);
    if (problema) this.tortos.push(problema);
    if (c.corpo.numero !== cab['webhook-id']) this.tortos.push('o webhook-id não é o numero');
  }
}

/** Um problema como o Regem manda (`application/problem+json`). */
export const problema = (status: number, nome: string, cabecalhos?: Record<string, string>): Resposta => ({
  status,
  corpo: { type: `https://dmstecnologias.com/problemas/${nome}`, detail: `recusado: ${nome}` },
  cabecalhos,
});
