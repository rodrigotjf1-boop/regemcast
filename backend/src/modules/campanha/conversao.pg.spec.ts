/**
 * A conversão das campanhas em vendas (plano de conversão, F1) contra o
 * Postgres de verdade, como `regemcast_app` (RLS valendo): a janela em blocos de
 * 24 h desde a entrega, o celular nas duas formas, o último toque entre duas
 * campanhas, quem não recebeu, a outra conta, a curva e o custo de várias
 * campanhas igual ao de uma (V74).
 *
 * Precisa de um banco DESCARTÁVEL com as migrations; sem as duas variáveis,
 * pula (o CI não tem banco): REGEMCAST_TESTE_PG_URL (como regemcast_app) e
 * REGEMCAST_TESTE_PG_SUPER (o dono do banco, só para montar os dados).
 * Telefones visivelmente fictícios (V34).
 */
jest.mock('../../config/env', () => ({ env: {} }));

import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { custoDaCampanha, custosDasCampanhas } from '../orcamento/custo.consulta';
import { curvaDaConversao, situacaoDasVendas, totaisDaConversao } from './conversao.consulta';
import { montarCurva, resumoDaConversao } from './conversao.regras';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

const H = 3_600_000;
const T0 = new Date('2026-11-01T15:00:00Z');
const em = (horas: number) => new Date(T0.getTime() + horas * H);

/** Celulares fictícios (com o 9) e a forma sem o 9 de um deles. */
const TEL = {
  ana: '5521960000201',
  bia: '5521960000202',
  biaSem9: '552160000202',
  caio: '5521960000203',
  davi: '5521960000204',
  eva: '5521960000205',
  evaSem9: '552160000205',
  fabi: '5521960000206',
  gil: '5521960000207',
  gilSem9: '552160000207',
} as const;

descrever('conversão das campanhas contra o Postgres', () => {
  let poolApp: Pool;
  let poolSuper: Pool;
  let ctx: ContextoDb;
  let conta: string;
  let outraConta: string;
  let camp1: string;
  let camp2: string;
  /** Eva: a 4 com o 9, a 5 sem o 9 — o último toque pela outra forma do celular. */
  let camp4: string;
  let camp5: string;
  /** Fabi (entrega à noite, pedido de madrugada) e Gil (na campanha com e sem o 9). */
  let camp6: string;
  const contatos = new Map<string, string>();

  const q = (texto: string, valores: unknown[] = []) => poolSuper.query(texto, valores);

  async function novaConta(): Promise<string> {
    const id = randomUUID();
    await q('insert into conta (id, nome, status) values ($1, $2, $3)', [id, 'Lanches Exemplo', 'ativa']);
    return id;
  }
  async function novaCampanha(c: string, status = 'concluida'): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into campanha (id, conta_id, nome, modelo_nome, modelo_idioma, modelo_categoria, status) values ($1, $2, 'Promo', 'promo', 'pt_BR', 'marketing', $3)`,
      [id, c, status],
    );
    return id;
  }
  async function entregar(c: string, campanhaId: string, tel: string, quando: Date | null, status = 'entregue') {
    await q(
      `insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, status, entregue_em, tarifa_tipo, tarifa_categoria)
       values ($1, $2, $3, $4, $5, $6, 'marketing')`,
      [c, campanhaId, tel, status, quando, status === 'entregue' || status === 'lida' ? 'regular' : null],
    );
  }
  async function contato(c: string, tel: string): Promise<string> {
    const id = randomUUID();
    await q(`insert into contato (id, conta_id, telefone_e164, consentimento_origem, consentimento_em) values ($1, $2, $3, 'declarado', now())`, [id, c, tel]);
    return id;
  }
  async function compra(c: string, contatoId: string, quando: Date, centavos: number) {
    await q(
      `insert into compra (conta_id, contato_id, fonte, id_externo, feita_em, valor_centavos) values ($1, $2, 'cardapioweb', $3, $4, $5)`,
      [c, contatoId, randomUUID(), quando, centavos],
    );
  }
  const naConta = <T>(fn: (db: never) => Promise<T>) => ctx.comConta(conta, (db) => fn(db as never));

  beforeAll(async () => {
    poolApp = new Pool({ connectionString: URL_APP, max: 4 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 3 });
    ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);

    conta = await novaConta();
    outraConta = await novaConta();
    await q(`insert into wa_conta (conta_id, waba_id, moeda) values ($1, $2, 'BRL')`, [conta, `waba-${conta.slice(0, 8)}`]);
    await q(
      `insert into tarifa_meta (moeda, ddi, categoria, valor, vigente_de) values ('BRL', '55', 'marketing', 0.5, '2026-01-01')
       on conflict do nothing`,
    );
    camp1 = await novaCampanha(conta);
    camp2 = await novaCampanha(conta);

    // Ana: recebeu a 1 em T0; comprou na 2ª hora (dia 1), na 30ª (dia 2) e na 80ª (dia 4).
    contatos.set('ana', await contato(conta, TEL.ana));
    await entregar(conta, camp1, TEL.ana, T0);
    await compra(conta, contatos.get('ana')!, em(2), 3000);
    await compra(conta, contatos.get('ana')!, em(30), 2000);
    await compra(conta, contatos.get('ana')!, em(80), 1000);
    // Bia: a campanha mandou COM o 9; o contato está SEM o 9. Comprou na 10ª hora. E um pedido ANTES da entrega.
    contatos.set('bia', await contato(conta, TEL.biaSem9));
    await entregar(conta, camp1, TEL.bia, T0);
    await compra(conta, contatos.get('bia')!, em(10), 5000);
    await compra(conta, contatos.get('bia')!, em(-5), 9900);
    // Caio: a mensagem falhou — não é entrega, e a compra dele não conta.
    contatos.set('caio', await contato(conta, TEL.caio));
    await entregar(conta, camp1, TEL.caio, null, 'falhou');
    await compra(conta, contatos.get('caio')!, em(3), 7700);
    // Davi: recebeu a 1 em T0 e a 2 em T0+24h; comprou na 30ª hora → vai para a 2 (último toque).
    contatos.set('davi', await contato(conta, TEL.davi));
    await entregar(conta, camp1, TEL.davi, T0);
    await entregar(conta, camp2, TEL.davi, em(24), 'lida');
    await compra(conta, contatos.get('davi')!, em(30), 4000);
    // Eva: recebeu a 4 (com o 9) em T0 e a 5 (SEM o 9) em T0+24h; comprou na 30ª hora → vai para a 5.
    camp4 = await novaCampanha(conta);
    camp5 = await novaCampanha(conta);
    contatos.set('eva', await contato(conta, TEL.eva));
    await entregar(conta, camp4, TEL.eva, T0);
    await entregar(conta, camp5, TEL.evaSem9, em(24));
    await compra(conta, contatos.get('eva')!, em(30), 6000);
    // Fabi: a 6 chegou às 22h; o pedido às 3h do dia seguinte (5 h depois) é do 1º dia, não do 2º.
    camp6 = await novaCampanha(conta);
    contatos.set('fabi', await contato(conta, TEL.fabi));
    await entregar(conta, camp6, TEL.fabi, new Date('2026-11-05T22:00:00Z'));
    await compra(conta, contatos.get('fabi')!, new Date('2026-11-06T03:00:00Z'), 2500);
    // Gil: a 6 tem o número dele nas DUAS formas; um contato, um pedido — conta uma vez.
    contatos.set('gil', await contato(conta, TEL.gil));
    await entregar(conta, camp6, TEL.gil, new Date('2026-11-05T22:00:00Z'));
    await entregar(conta, camp6, TEL.gilSem9, new Date('2026-11-05T22:00:00Z'));
    await compra(conta, contatos.get('gil')!, new Date('2026-11-06T01:00:00Z'), 1500);
    // A outra conta: o mesmo número, uma compra — nunca entra aqui.
    const deFora = await contato(outraConta, TEL.ana);
    await compra(outraConta, deFora, em(5), 99_900);
  });

  afterAll(async () => {
    await poolApp.end();
    await poolSuper.end();
  });

  it('janela de 3 dias: entregues, compradores, pedidos, faturamento, sobreposto e a mediana', async () => {
    const t = (await naConta((db) => totaisDaConversao(db, conta, [camp1], 3))).get(camp1)!;
    // Entregues: Ana, Bia, Davi (Caio falhou). Compraram: Ana (dia 1 e 2) e Bia (dia 1, pelo gêmeo).
    expect(t).toMatchObject({ entregues: 3, compradores: 2, pedidos: 3, faturamentoCentavos: 10_000, sobrepostos: 1 });
    // Primeiro pedido: Ana na 2ª hora, Bia na 10ª → mediana 6 h.
    expect(t.horasAtePrimeiroPedido).toBeCloseTo(6, 5);
    expect(t.ultimaEntrega?.toISOString()).toBe(T0.toISOString());
  });

  it('a janela muda o que conta: 1º dia e até 5 dias', async () => {
    const um = (await naConta((db) => totaisDaConversao(db, conta, [camp1], 1))).get(camp1)!;
    expect(um).toMatchObject({ pedidos: 2, faturamentoCentavos: 8000 });
    const cinco = (await naConta((db) => totaisDaConversao(db, conta, [camp1], 5))).get(camp1)!;
    expect(cinco).toMatchObject({ pedidos: 4, faturamentoCentavos: 11_000 });
  });

  it('o pedido depois de duas campanhas vai para a mais recente', async () => {
    const t = (await naConta((db) => totaisDaConversao(db, conta, [camp2], 3))).get(camp2)!;
    expect(t).toMatchObject({ entregues: 1, compradores: 1, pedidos: 1, faturamentoCentavos: 4000, sobrepostos: 0 });
  });

  it('o último toque vale com a campanha nova na OUTRA forma do celular', async () => {
    const t = await naConta((db) => totaisDaConversao(db, conta, [camp4, camp5], 3));
    expect(t.get(camp4)).toMatchObject({ pedidos: 0, sobrepostos: 1 });
    expect(t.get(camp5)).toMatchObject({ pedidos: 1, faturamentoCentavos: 6000 });
  });

  it('o "1º dia" são as 24 h depois da entrega, não o dia do calendário; e a mesma pessoa nas duas formas conta uma vez', async () => {
    const t = (await naConta((db) => totaisDaConversao(db, conta, [camp6], 1))).get(camp6)!;
    expect(t).toMatchObject({ compradores: 2, pedidos: 2, faturamentoCentavos: 4000 });
    const linhas = await naConta((db) => curvaDaConversao(db, conta, camp6, 3));
    expect(linhas).toEqual([{ dia: 1, pedidos: 2, faturamentoCentavos: 4000, novosCompradores: 2 }]);
  });

  it('várias campanhas numa consulta dão o mesmo que uma a uma', async () => {
    const juntas = await naConta((db) => totaisDaConversao(db, conta, [camp1, camp2], 3));
    const so1 = (await naConta((db) => totaisDaConversao(db, conta, [camp1], 3))).get(camp1);
    const so2 = (await naConta((db) => totaisDaConversao(db, conta, [camp2], 3))).get(camp2);
    expect(juntas.get(camp1)).toEqual(so1);
    expect(juntas.get(camp2)).toEqual(so2);
  });

  it('a curva: dias com pedido, quem comprou pela primeira vez, e o acumulado', async () => {
    const linhas = await naConta((db) => curvaDaConversao(db, conta, camp1, 3));
    expect(linhas).toEqual([
      { dia: 1, pedidos: 2, faturamentoCentavos: 8000, novosCompradores: 2 },
      { dia: 2, pedidos: 1, faturamentoCentavos: 2000, novosCompradores: 0 },
    ]);
    const curva = montarCurva(3, linhas, 150);
    expect(curva[2]).toMatchObject({ acumuladoCentavos: 10_000, compradoresAcumulados: 2 });
  });

  it('o custo de várias campanhas é o mesmo de cada uma (V74), e o retorno sai dele', async () => {
    const campanhas = [
      { id: camp1, status: 'concluida', modeloCategoria: 'marketing' },
      { id: camp2, status: 'concluida', modeloCategoria: 'marketing' },
    ];
    const juntos = await naConta((db) => custosDasCampanhas(db, conta, campanhas));
    for (const c of campanhas) {
      expect(juntos.get(c.id)).toEqual(await naConta((db) => custoDaCampanha(db, conta, c)));
    }
    // A 1 teve 3 mensagens cobradas a R$ 0,50 = R$ 1,50.
    expect(juntos.get(camp1)?.gastoCentavos).toBe(150);
    const t = (await naConta((db) => totaisDaConversao(db, conta, [camp1], 3))).get(camp1)!;
    const r = resumoDaConversao(3, t, juntos.get(camp1)!, new Date('2026-12-01T00:00:00Z'));
    expect(r.roas).toBeCloseTo(10_000 / 150, 6);
    expect(r.investido).toEqual({ centavos: 150, moeda: 'BRL', motivo: null });
  });

  it('a outra conta não vê nada desta, nem desta campanha', async () => {
    const deFora = await ctx.comConta(outraConta, (db) => totaisDaConversao(db as never, outraConta, [camp1], 3));
    expect(deFora.get(camp1)).toBeUndefined();
  });

  it('de onde vêm as vendas: sem o Cardápio Web ligado, diz; com compra dele, lista a fonte', async () => {
    const s = await naConta((db) => situacaoDasVendas(db, conta));
    expect(s).toEqual({ cardapioWeb: false, fontes: ['cardapioweb'], atualizadasAte: null });
  });
});
