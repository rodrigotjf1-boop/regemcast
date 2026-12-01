/**
 * "Antes de disparar" (plano de conversão, F3) contra o Postgres de verdade,
 * como `regemcast_app` (RLS valendo): o "recebeu marketing" igual à regra do
 * descanso no envio (`recebeuMarketingRecente`) em vários prazos (V74), as duas
 * formas do celular, a campanha que está saindo, o modelo sem categoria, o de
 * utilidade, a outra conta e a própria campanha; o ritmo de compra com o último
 * toque e só as janelas fechadas; a taxa do 131049; a qualidade do pior número;
 * o serviço inteiro; e o tempo com milhares de pessoas (V18).
 *
 * Precisa de um banco DESCARTÁVEL com as migrations; sem as duas variáveis,
 * pula (o CI não tem banco): REGEMCAST_TESTE_PG_URL (como regemcast_app) e
 * REGEMCAST_TESTE_PG_SUPER (o dono do banco, só para montar os dados).
 * Telefones visivelmente fictícios (V34).
 */
jest.mock('../../config/env', () => ({ env: {} }));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { consultaDoPublico, limiteDaMeta, publicoAntesDeDisparar, qualidadeDoNumero } from './antes-de-disparar.consulta';
import { montarRitmo, recebeuAte } from './antes-de-disparar.regras';
import { CampanhaService, recebeuMarketingRecente } from './campanha.service';
import { ritmoDaConversao } from './conversao.consulta';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

const H = 3_600_000;
const D = 24 * H;
const AGORA = Date.now();
const ha = (ms: number) => new Date(AGORA - ms);

/** Celulares fictícios (com o 9) e a forma sem o 9 de alguns. */
const TEL = {
  ana: '5521970000301',
  bia: '5521970000302',
  biaSem9: '552170000302',
  caio: '5521970000303',
  davi: '5521970000304',
  eva: '5521970000305',
  fabi: '5521970000306',
  gil: '5521970000307',
  hugo: '5521970000308',
  ivo: '5521970000309',
  juca: '5521970000310',
  lia: '5521970000311',
  mia: '5521970000312',
  miaSem9: '552170000312',
} as const;

interface Linha {
  enviada?: Date | null;
  entregue?: Date | null;
  lida?: Date | null;
  falhou?: Date | null;
  erro?: number | null;
}

descrever('"Antes de disparar" contra o Postgres', () => {
  let poolApp: Pool;
  let poolSuper: Pool;
  let ctx: ContextoDb;
  let servico: CampanhaService;
  let conta: string;
  let outraConta: string;
  let contaRitmo: string;
  /** O rascunho de marketing, com descanso de 3 dias, e os pendentes dele. */
  let rascunho: string;
  /** Pausada: a outra forma do celular da Mia já saiu NESTA campanha — não conta. */
  let pausada: string;
  let concluida: string;

  const q = (texto: string, valores: unknown[] = []) => poolSuper.query(texto, valores);

  async function novaConta(): Promise<string> {
    const id = randomUUID();
    await q('insert into conta (id, nome, status) values ($1, $2, $3)', [id, 'Lanches Exemplo', 'ativa']);
    return id;
  }
  async function novaCampanha(c: string, status: string, categoria: string | null = 'MARKETING', descanso: number | null = null): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into campanha (id, conta_id, nome, modelo_nome, modelo_idioma, modelo_categoria, status, descanso_dias)
       values ($1, $2, 'Promo', 'promo', 'pt_BR', $3, $4, $5)`,
      [id, c, categoria, status, descanso],
    );
    return id;
  }
  async function linha(c: string, campanhaId: string, tel: string, status: string, l: Linha = {}) {
    await q(
      `insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, status, enviada_em, entregue_em, lida_em, falhou_em, erro_codigo)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [c, campanhaId, tel, status, l.enviada ?? null, l.entregue ?? null, l.lida ?? null, l.falhou ?? null, l.erro ?? null],
    );
  }
  async function contato(c: string, tel: string): Promise<string> {
    const id = randomUUID();
    await q(`insert into contato (id, conta_id, telefone_e164, consentimento_origem, consentimento_em) values ($1, $2, $3, 'declarado', now())`, [id, c, tel]);
    return id;
  }
  async function compra(c: string, contatoId: string, quando: Date) {
    await q(`insert into compra (conta_id, contato_id, fonte, id_externo, feita_em, valor_centavos) values ($1, $2, 'cardapioweb', $3, $4, 1000)`, [
      c,
      contatoId,
      randomUUID(),
      quando,
    ]);
  }
  async function numero(c: string, waConta: string, status: string, qualidade: string) {
    await q(`insert into wa_numero (conta_id, wa_conta_id, phone_number_id, status, qualidade) values ($1, $2, $3, $4, $5)`, [
      c,
      waConta,
      `pn-000-${randomUUID().slice(0, 8)}`,
      status,
      qualidade,
    ]);
  }
  async function waConta(c: string): Promise<string> {
    const r = await q(`insert into wa_conta (conta_id, waba_id, moeda) values ($1, $2, 'BRL') returning id`, [c, `waba-000-${randomUUID().slice(0, 8)}`]);
    return (r.rows[0] as { id: string }).id;
  }
  const naConta = <T>(c: string, fn: (db: never) => Promise<T>) => ctx.comConta(c, (db) => fn(db as never));

  beforeAll(async () => {
    poolApp = new Pool({ connectionString: URL_APP, max: 4 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 3 });
    ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);
    servico = new CampanhaService(ctx, null as never, null as never, null as never, null as never, null as never, null as never, null as never);

    conta = await novaConta();
    outraConta = await novaConta();
    contaRitmo = await novaConta();

    rascunho = await novaCampanha(conta, 'rascunho', 'MARKETING', 3);
    const promo = await novaCampanha(conta, 'concluida');
    const util = await novaCampanha(conta, 'concluida', 'UTILITY');
    const semCategoria = await novaCampanha(conta, 'concluida', null);
    const saindo = await novaCampanha(conta, 'enviando');
    const deFora = await novaCampanha(outraConta, 'concluida');
    concluida = promo;

    // Os pendentes do rascunho (10) e uma falha dele, que não é público.
    for (const t of ['ana', 'bia', 'caio', 'davi', 'eva', 'fabi', 'gil', 'hugo', 'ivo', 'juca'] as const) {
      await linha(conta, rascunho, TEL[t], 'pendente');
    }
    await linha(conta, rascunho, TEL.lia, 'falhou', { falhou: ha(H), erro: 131026 });

    // Ana: marketing entregue há 2 h → 1º bloco.
    await linha(conta, promo, TEL.ana, 'entregue', { enviada: ha(2 * H), entregue: ha(2 * H) });
    // Bia: o rascunho tem o número COM o 9; a outra campanha foi SEM o 9, lida, há 50 h → 3º bloco.
    await linha(conta, promo, TEL.biaSem9, 'lida', { enviada: ha(50 * H), lida: ha(49 * H) });
    // Caio: só "enviada" (a Meta aceitou), há 140 h → 6º bloco.
    await linha(conta, promo, TEL.caio, 'enviada', { enviada: ha(140 * H) });
    // Davi: utilidade há 2 h (não é marketing) e um marketing SEGURADO (131049) há 5 h — falha não é "recebeu".
    await linha(conta, util, TEL.davi, 'entregue', { enviada: ha(2 * H), entregue: ha(2 * H) });
    const promo2 = await novaCampanha(conta, 'concluida');
    await linha(conta, promo2, TEL.davi, 'falhou', { enviada: ha(6 * H), falhou: ha(5 * H), erro: 131049 });
    // Eva: outra campanha está saindo para ela AGORA → conta como agora (bloco 0).
    await linha(conta, saindo, TEL.eva, 'enviando');
    // Fabi: cancelado (não saiu) e um 131049 de 30 h atrás (fora das 24 h).
    const promo3 = await novaCampanha(conta, 'cancelada');
    await linha(conta, promo3, TEL.fabi, 'cancelado');
    await linha(conta, promo2, TEL.fabi, 'falhou', { enviada: ha(31 * H), falhou: ha(30 * H), erro: 131049 });
    // Gil: recebeu marketing há 1 h, mas na OUTRA conta.
    await linha(outraConta, deFora, TEL.gil, 'entregue', { enviada: ha(H), entregue: ha(H) });
    // Hugo: campanha antiga sem categoria gravada → conta como marketing, há 20 h.
    await linha(conta, semCategoria, TEL.hugo, 'entregue', { enviada: ha(20 * H), entregue: ha(20 * H) });
    // Ivo: marketing há 200 h → 9º bloco (fora dos 7 dias).
    await linha(conta, promo, TEL.ivo, 'entregue', { enviada: ha(200 * H), entregue: ha(200 * H) });
    // Um marketing de 40 dias atrás: fora da taxa de 30 dias.
    await linha(conta, promo3, TEL.juca, 'entregue', { enviada: ha(40 * D), entregue: ha(40 * D) });

    // A pausada: Mia pendente COM o 9; a forma SEM o 9 já saiu nesta mesma campanha há 1 h.
    pausada = await novaCampanha(conta, 'pausada', 'MARKETING', 3);
    await linha(conta, pausada, TEL.mia, 'pendente');
    await linha(conta, pausada, TEL.miaSem9, 'enviada', { enviada: ha(H) });

    // Números: um bom e um em atenção prontos, um ruim ainda pendente; o da outra conta é ruim.
    const w = await waConta(conta);
    await numero(conta, w, 'registrado', 'verde');
    await numero(conta, w, 'registrado', 'amarela');
    await numero(conta, w, 'pendente', 'vermelha');
    await numero(outraConta, await waConta(outraConta), 'registrado', 'vermelha');
  });

  afterAll(async () => {
    await poolApp.end();
    await poolSuper.end();
  });

  it('quem ainda vai receber e a distância da última mensagem de marketing de outra campanha', async () => {
    const p = await naConta(conta, (db) => publicoAntesDeDisparar(db, conta, rascunho));
    expect(p.publico).toBe(10);
    expect(p.recebeu).toEqual([
      { dias: 0, pessoas: 1 }, // Eva (saindo agora)
      { dias: 1, pessoas: 2 }, // Ana (2 h) e Hugo (20 h, sem categoria)
      { dias: 3, pessoas: 1 }, // Bia (50 h, pela outra forma)
      { dias: 6, pessoas: 1 }, // Caio (140 h, só enviada)
      { dias: 9, pessoas: 1 }, // Ivo (200 h)
      { dias: 41, pessoas: 1 }, // Juca (40 dias e alguns segundos)
    ]);
    expect(p.seguradas24h).toBe(1); // Davi
  });

  it.each([1, 2, 3, 5, 7, 10])('em %i dias, o quadro conta o mesmo que o descanso do envio (V74)', async (dias) => {
    const p = await naConta(conta, (db) => publicoAntesDeDisparar(db, conta, rascunho));
    const r = (await naConta(conta, (db: { execute: (s: unknown) => Promise<{ rows: Array<{ n: number }> }> }) =>
      db.execute(sql`
        select count(*)::int as n
          from campanha_destinatario d
         where d.campanha_id = ${rascunho}
           and d.status = 'pendente'
           and ${recebeuMarketingRecente(sql`d.conta_id`, sql`d.telefone_e164`, dias, sql`d.campanha_id`)}
      `),
    )) as { rows: Array<{ n: number }> };
    expect(recebeuAte(p.recebeu, dias)).toBe(Number(r.rows[0].n));
  });

  it('a própria campanha não conta: a outra forma do celular que já saiu nela não é "recebeu"', async () => {
    const p = await naConta(conta, (db) => publicoAntesDeDisparar(db, conta, pausada));
    expect(p).toEqual({ publico: 1, recebeu: [], seguradas24h: 0 });
  });

  it('a outra conta não vê nada desta', async () => {
    const p = await naConta(outraConta, (db) => publicoAntesDeDisparar(db, outraConta, rascunho));
    expect(p).toEqual({ publico: 0, recebeu: [], seguradas24h: 0 });
  });

  it('o marketing aceito nos últimos 30 dias e o segurado (131049)', async () => {
    // Aceitas: Ana, Bia, Caio, Hugo, Ivo, o 131049 do Davi e o da Fabi, e a Mia da pausada = 8.
    // Fora: a utilidade do Davi, o "enviando" sem envio, o cancelado e o de 40 dias.
    expect(await naConta(conta, (db) => limiteDaMeta(db, conta))).toEqual({ enviadas: 8, seguradas: 2 });
  });

  it('a qualidade: a pior entre os números prontos, só desta conta', async () => {
    expect(await naConta(conta, (db) => qualidadeDoNumero(db, conta))).toEqual({ qualidade: 'amarela', em: null });
    expect(await naConta(contaRitmo, (db) => qualidadeDoNumero(db, contaRitmo))).toBeNull();
  });

  describe('o ritmo de compra', () => {
    let campK: string;
    beforeAll(async () => {
      campK = await novaCampanha(contaRitmo, 'concluida');
      const recente = await novaCampanha(contaRitmo, 'concluida');
      const antiga = await novaCampanha(contaRitmo, 'concluida');
      const depois = await novaCampanha(contaRitmo, 'concluida');
      const entregaK = ha(20 * D);
      const k = async (i: number, horas: number[], entrega = entregaK, camp = campK) => {
        const tel = `55219700004${String(i).padStart(2, '0')}`;
        const id = await contato(contaRitmo, tel);
        await linha(contaRitmo, camp, tel, 'entregue', { enviada: entrega, entregue: entrega });
        for (const h of horas) await compra(contaRitmo, id, new Date(entrega.getTime() + h * H));
        return { id, tel };
      };
      // 20 pedidos da K: 10 no 1º dia, 6 no 2º, 2 no 3º, 2 no 5º.
      await k(1, [1, 2, 3, 4, 30, 40]);
      await k(2, [5, 6, 7, 26, 27, 50]);
      await k(3, [8, 9, 10, 28, 29, 100]);
      await k(4, [60, 101]);
      // Janela aberta (entregue há 5 dias): não entra.
      await k(5, [2], ha(5 * D), recente);
      // Mensagem de 70 dias atrás: fora dos 60.
      await k(6, [2], ha(70 * D), antiga);
      // Pedido antes da entrega e no 11º dia: fora da janela.
      await k(8, [-5, 250]);
      // Recebeu a K e, 12 h depois, outra campanha; o pedido 18 h depois da K vai para a nova (6 h depois dela: 1º dia).
      const sete = await k(7, [18]);
      await linha(contaRitmo, depois, sete.tel, 'entregue', { enviada: ha(20 * D - 12 * H), entregue: ha(20 * D - 12 * H) });
    });

    it('os pedidos por dia, com o último toque e só as janelas já fechadas', async () => {
      const linhas = await naConta(contaRitmo, (db) => ritmoDaConversao(db, contaRitmo, 60, 10));
      expect(linhas).toEqual([
        { dia: 1, pedidos: 11 },
        { dia: 2, pedidos: 6 },
        { dia: 3, pedidos: 2 },
        { dia: 5, pedidos: 2 },
      ]);
      expect(montarRitmo(linhas)).toMatchObject({ pedidos: 21, diaDosOitenta: 2, intervaloDias: 3 });
    });

    it('a outra conta não soma pedido desta', async () => {
      expect(await naConta(conta, (db) => ritmoDaConversao(db, conta, 60, 10))).toEqual([]);
    });
  });

  describe('o serviço inteiro (como o pedido: dentro da transação da conta)', () => {
    const doServico = (c: string, id: string) => ctx.comConta(c, () => servico.antesDeDisparar(c, id));

    it('os números e as dicas do rascunho', async () => {
      const r = await doServico(conta, rascunho);
      expect(r).toMatchObject({
        publico: 10,
        marketing: true,
        recebeuMarketing: [
          { dias: 1, pessoas: 3 },
          { dias: 3, pessoas: 4 },
          { dias: 7, pessoas: 5 },
        ],
        descanso: { dias: 3, tira: 4 },
        ritmo: null,
        limiteDaMeta: { periodoDias: 30, enviadas: 8, seguradas: 2, seguradasDoPublico24h: 1 },
        qualidade: { numero: 'amarela', lidaEm: null },
      });
      expect(r.dicas.map((d) => [d.chave, d.tom])).toEqual([
        ['segurada_24h', 'atencao'],
        ['qualidade', 'atencao'],
        ['descanso', 'informacao'],
        ['ritmo_sem_vendas', 'informacao'],
        ['seguradas_30d', 'informacao'],
      ]);
    });

    it('com vendas, o ritmo aparece', async () => {
      const semNada = await novaCampanha(contaRitmo, 'rascunho', 'MARKETING', 3);
      await linha(contaRitmo, semNada, '5521970000499', 'pendente');
      const r = await doServico(contaRitmo, semNada);
      expect(r.ritmo).toMatchObject({ pedidos: 21, intervaloDias: 3 });
      expect(r.dicas.map((d) => d.chave)).toContain('ritmo');
    });

    it('campanha que já saiu: 400; de outra conta: 404', async () => {
      await expect(doServico(conta, concluida)).rejects.toBeInstanceOf(BadRequestException);
      await expect(doServico(outraConta, rascunho)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('milhares de pessoas: os envios de cada uma pelo índice do telefone, não uma leitura por campanha (V18)', async () => {
    const grande = await novaConta();
    const camp = await novaCampanha(grande, 'rascunho', 'MARKETING', 3);
    // 2.000 pendentes; 10 campanhas antigas com os mesmos números, alternando as duas formas (20.000 envios).
    // O plano ruim (ler o índice da campanha uma vez por campanha, por pessoa) só apareceu com as estatísticas
    // de "campanha" desatualizadas, que o teste não reproduz sem forjar o catálogo: aqui se confere o plano bom.
    await q(
      `insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, status)
       select $1, $2, '552198' || lpad(i::text, 7, '0'), 'pendente' from generate_series(1, 2000) i`,
      [grande, camp],
    );
    await q(
      `insert into campanha (id, conta_id, nome, modelo_nome, modelo_idioma, modelo_categoria, status)
       select gen_random_uuid(), $1, 'Antiga', 'promo', 'pt_BR', 'MARKETING', 'concluida' from generate_series(1, 10)`,
      [grande],
    );
    await q(
      `insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, status, enviada_em, entregue_em)
       select $1, c.id, case when c.n % 2 = 0 then '552198' else '55218' end || lpad(i::text, 7, '0'), 'entregue',
              now() - (i % 240) * interval '1 hour', now() - (i % 240) * interval '1 hour'
         from (select id, row_number() over (order by id) as n from campanha where conta_id = $1 and status = 'concluida') c
         cross join generate_series(1, 2000) i`,
      [grande],
    );
    await q('analyze campanha_destinatario');
    await q('analyze campanha');
    const inicio = Date.now();
    const p = await naConta(grande, (db) => publicoAntesDeDisparar(db, grande, camp));
    const ms = Date.now() - inicio;
    expect(p.publico).toBe(2000);
    expect(recebeuAte(p.recebeu, 10)).toBe(2000);
    expect(ms).toBeLessThan(1500);

    // O plano, como o papel da aplicação: os envios da pessoa (fora o próprio público) saem do índice
    // (conta_id, telefone_e164), no máximo uma leitura por forma do celular de cada pessoa.
    const plano = (await naConta(grande, (db: { execute: (s: unknown) => Promise<{ rows: Array<Record<string, unknown>> }> }) =>
      db.execute(sql`explain (analyze, format json) ${consultaDoPublico(grande, camp)}`),
    )) as { rows: Array<Record<string, unknown>> };
    const leituras: Array<{ indice: string; loops: number }> = [];
    const andar = (no: Record<string, unknown>) => {
      if (no['Relation Name'] === 'campanha_destinatario' && Number(no['Actual Loops']) > 1) {
        // Na leitura por mapa de bits, o índice está no nó filho.
        const filhos = (no.Plans as Array<Record<string, unknown>> | undefined) ?? [];
        const indice = no['Index Name'] ?? filhos.find((f) => f['Index Name'])?.['Index Name'] ?? no['Node Type'];
        leituras.push({ indice: String(indice), loops: Number(no['Actual Loops']) });
      }
      for (const filho of (no.Plans as Array<Record<string, unknown>> | undefined) ?? []) andar(filho);
    };
    const raiz = (plano.rows[0]['QUERY PLAN'] as Array<{ Plan: Record<string, unknown> }>)[0].Plan;
    andar(raiz);
    expect(leituras.length).toBeGreaterThan(0);
    expect(leituras.every((l) => l.indice === 'idx_campanha_destinatario_telefone')).toBe(true);
    expect(leituras.reduce((s, l) => s + l.loops, 0)).toBeLessThanOrEqual(2 * 2000);
    // O prazo do TESTE cobre montar 22 mil linhas, os `analyze` e o EXPLAIN no banco recém-criado (cache frio passou
    // dos 5 s padrão); o limite da CONSULTA continua sendo o `ms < 1500` acima.
  }, 60_000);
});
