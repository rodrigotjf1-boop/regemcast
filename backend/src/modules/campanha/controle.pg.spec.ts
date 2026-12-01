/**
 * Plano de conversão, F5 — o grupo de controle contra o Postgres de verdade,
 * como `regemcast_app` (RLS valendo): o sorteio na montagem (pela base e pela
 * lista, ~10%, ninguém nos dois, fixo ao montar de novo, quem saiu e quem está
 * sem WhatsApp fora), o mínimo de 200, os números digitados, as compras do
 * grupo na janela (a partir da 1ª entrega, com o último toque e as duas formas
 * do celular), a comparação na conversão, o resumo e a edição.
 *
 * Precisa de um banco DESCARTÁVEL com as migrations; sem as duas variáveis,
 * pula (o CI não tem banco). Telefones visivelmente fictícios (V34).
 */
jest.mock('../../config/env', () => ({ env: {} }));

import { BadRequestException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { CampanhaService } from './campanha.service';
import { vendasDoControle } from './conversao.consulta';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

const H = 3_600_000;
const D = 24 * H;
const T = new Date(Date.now() - 10 * D);
const depois = (horas: number) => new Date(T.getTime() + horas * H);
/** Celular fictício nº i, com o 9 (e sem o 9, quando pedido). */
const tel = (i: number, sem9 = false) => (sem9 ? '552170' : '5521970') + String(700000 + i).padStart(6, '0');

type Montado = { total: number; controle: number };

descrever('grupo de controle (F5) contra o Postgres', () => {
  let poolApp: Pool;
  let poolSuper: Pool;
  let ctx: ContextoDb;
  let servico: CampanhaService;
  let conta: string;
  let outraConta: string;

  const q = (texto: string, valores: unknown[] = []) => poolSuper.query(texto, valores);
  const montar = (c: string, campanhaId: string, dto: Record<string, unknown>) =>
    ctx.comConta(c, () => (servico as unknown as { montarPublico: (a: string, b: string, d: unknown) => Promise<Montado> }).montarPublico(c, campanhaId, dto));
  async function novaConta(): Promise<string> {
    const id = randomUUID();
    await q('insert into conta (id, nome, status) values ($1, $2, $3)', [id, 'Lanches Exemplo', 'ativa']);
    return id;
  }
  async function novaCampanha(c: string, controle: number | null = null, status = 'rascunho'): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into campanha (id, conta_id, nome, modelo_nome, modelo_idioma, modelo_categoria, status, controle_percentual)
       values ($1, $2, 'Promo', 'promo', 'pt_BR', 'MARKETING', $3, $4)`,
      [id, c, status, controle],
    );
    return id;
  }
  /** Contatos 1..n da conta; os de `optOut` pediram para sair, os de `semWhatsapp` foram recusados. */
  async function contatos(c: string, n: number, optOut: number[] = [], semWhatsapp: number[] = []) {
    await q(
      `insert into contato (conta_id, telefone_e164, consentimento_origem, consentimento_em, opt_out, sem_whatsapp_em)
       select $1, '5521970' || lpad((700000 + i)::text, 6, '0'), 'declarado', now(), i = any($2::int[]),
              case when i = any($3::int[]) then now() end
         from generate_series(1, $4::int) i`,
      [c, optOut, semWhatsapp, n],
    );
  }
  const quantos = async (tabela: 'campanha_destinatario' | 'campanha_controle', campanhaId: string) =>
    Number((await q(`select count(*)::int as n from ${tabela} where campanha_id = $1`, [campanhaId])).rows[0].n);

  beforeAll(async () => {
    poolApp = new Pool({ connectionString: URL_APP, max: 4 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 3 });
    ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);
    servico = new CampanhaService(ctx, null as never, null as never, { registrar: jest.fn() } as never, null as never, null as never, null as never, null as never);
    conta = await novaConta();
    outraConta = await novaConta();
    // 1.000 contatos; 5 pediram para sair; 100 estão sem WhatsApp (6..105) — com 100, a chance de NENHUM cair no
    // sorteio de 10% é 0,9^100 ≈ 0,003%: o teste de "sem WhatsApp não vai para o controle" não depende de sorte.
    await contatos(
      conta,
      1000,
      [1, 2, 3, 4, 5],
      Array.from({ length: 100 }, (_, i) => i + 6),
    );
  });

  afterAll(async () => {
    await poolApp.end();
    await poolSuper.end();
  });

  it('pela base: ~10% no controle, ninguém nos dois, quem saiu fora; sem WhatsApp não vai para o controle', async () => {
    const camp = await novaCampanha(conta);
    const m = await montar(conta, camp, { daBase: { origem: 'base' }, controlePercentual: 10 });
    expect(m.controle).toBeGreaterThan(60);
    expect(m.controle).toBeLessThan(140);
    expect(await quantos('campanha_controle', camp)).toBe(m.controle);
    expect(await quantos('campanha_destinatario', camp)).toBe(m.total);
    const nosDois = await q(
      `select count(*)::int as n from campanha_controle g join campanha_destinatario d on d.campanha_id = g.campanha_id and d.telefone_e164 = g.telefone_e164 where g.campanha_id = $1`,
      [camp],
    );
    expect(nosDois.rows[0].n).toBe(0);
    // Quem saiu não está em lugar nenhum; quem está sem WhatsApp nunca está no controle.
    const fora = await q(
      `select (select count(*)::int from campanha_controle g join contato c on c.id = g.contato_id where g.campanha_id = $1 and (c.opt_out or c.sem_whatsapp_em is not null)) as no_controle,
              (select count(*)::int from campanha_destinatario d join contato c on c.telefone_e164 = d.telefone_e164 and c.conta_id = d.conta_id where d.campanha_id = $1 and c.opt_out) as saiu_e_recebe`,
      [camp],
    );
    expect(fora.rows[0]).toEqual({ no_controle: 0, saiu_e_recebe: 0 });
    // Todo mundo que pode, num dos dois: 995 (1.000 − 5 que saíram), menos os sem WhatsApp que o sorteio tirou do
    // controle — e esses existem (senão o filtro acima não estaria sendo provado).
    const semWhatsappSorteados = 995 - (m.total + m.controle);
    expect(semWhatsappSorteados).toBeGreaterThan(0);
    expect(semWhatsappSorteados).toBeLessThan(30);
  });

  it('o sorteio é fixo: montar de novo a MESMA campanha dá o mesmo grupo; outra campanha, outro grupo', async () => {
    const camp = await novaCampanha(conta);
    await montar(conta, camp, { daBase: { origem: 'base' }, controlePercentual: 10 });
    const antes = (await q(`select array_agg(contato_id order by contato_id) as g from campanha_controle where campanha_id = $1`, [camp])).rows[0].g;
    await q(`delete from campanha_controle where campanha_id = $1`, [camp]);
    await q(`delete from campanha_destinatario where campanha_id = $1`, [camp]);
    await montar(conta, camp, { daBase: { origem: 'base' }, controlePercentual: 10 });
    const depoisDeRemontar = (await q(`select array_agg(contato_id order by contato_id) as g from campanha_controle where campanha_id = $1`, [camp])).rows[0].g;
    expect(depoisDeRemontar).toEqual(antes);
    const outra = await novaCampanha(conta);
    await montar(conta, outra, { daBase: { origem: 'base' }, controlePercentual: 10 });
    const daOutra = (await q(`select array_agg(contato_id order by contato_id) as g from campanha_controle where campanha_id = $1`, [outra])).rows[0].g;
    expect(daOutra).not.toEqual(antes);
  });

  it('pela lista também; sem grupo de controle nada vai para a tabela', async () => {
    const lista = randomUUID();
    await q(`insert into contato_lista (id, conta_id, nome) values ($1, $2, 'Clientes da lista')`, [lista, conta]);
    await q(
      `insert into contato_lista_item (conta_id, lista_id, contato_id)
       select $1, $2, id from contato where conta_id = $1 order by telefone_e164 limit 400`,
      [conta, lista],
    );
    const camp = await novaCampanha(conta);
    const m = await montar(conta, camp, { listaId: lista, controlePercentual: 10 });
    expect(m.controle).toBeGreaterThan(15);
    // 400 da lista, menos os que saíram (5) e os sem WhatsApp sorteados.
    expect(m.total + m.controle).toBeGreaterThanOrEqual(365);
    expect(m.total + m.controle).toBeLessThanOrEqual(395);
    const sem = await novaCampanha(conta);
    const s = await montar(conta, sem, { listaId: lista });
    expect(s.controle).toBe(0);
    expect(await quantos('campanha_controle', sem)).toBe(0);
  });

  it('público com menos de 200: recusa, e nada fica gravado (a transação desfaz)', async () => {
    const pequena = await novaConta();
    await contatos(pequena, 150);
    const camp = await novaCampanha(pequena);
    await expect(montar(pequena, camp, { daBase: { origem: 'base' }, controlePercentual: 10 })).rejects.toThrow(/pelo menos 200 pessoas/);
    expect(await quantos('campanha_controle', camp)).toBe(0);
    expect(await quantos('campanha_destinatario', camp)).toBe(0);
  });

  it('números digitados com grupo de controle: recusa', async () => {
    const camp = await novaCampanha(conta);
    await expect(
      montar(conta, camp, { destinatarios: [{ telefone: '+5521970000001' }], controlePercentual: 10 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('as compras do grupo na janela', () => {
    let camp: string;
    let outraCamp: string;
    const contatoDe = async (i: number) => (await q(`select id from contato where conta_id = $1 and telefone_e164 = $2`, [conta, tel(i)])).rows[0].id as string;
    const comprar = async (contatoId: string, quando: Date, centavos = 3000) =>
      q(`insert into compra (conta_id, contato_id, fonte, id_externo, feita_em, valor_centavos) values ($1, $2, 'cardapioweb', $3, $4, $5)`, [
        conta,
        contatoId,
        randomUUID(),
        quando,
        centavos,
      ]);

    beforeAll(async () => {
      camp = await novaCampanha(conta, 10, 'concluida');
      outraCamp = await novaCampanha(conta, null, 'concluida');
      // Quem recebeu: 900..903; a 1ª entrega em T (é dela que a janela do controle conta).
      for (const [i, h] of [[900, 0], [901, 2], [902, 5], [903, 30]] as const) {
        await q(`insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, status, enviada_em, entregue_em) values ($1, $2, $3, 'entregue', $4, $4)`, [
          conta,
          camp,
          tel(i),
          depois(h),
        ]);
      }
      // O grupo de controle: 950..955 (gravado direto, como o sorteio gravaria).
      for (const i of [950, 951, 952, 953, 954, 955]) {
        await q(`insert into campanha_controle (conta_id, campanha_id, contato_id, telefone_e164) values ($1, $2, $3, $4)`, [conta, camp, await contatoDe(i), tel(i)]);
      }
      // 950: comprou 10 h depois da 1ª entrega → conta. 951: duas compras no 2º dia → um comprador, dois pedidos.
      await comprar(await contatoDe(950), depois(10));
      await comprar(await contatoDe(951), depois(30), 2000);
      await comprar(await contatoDe(951), depois(40), 1000);
      // 952: comprou ANTES da 1ª entrega → não conta. 953: no 5º dia → fora da janela de 3.
      await comprar(await contatoDe(952), depois(-2));
      await comprar(await contatoDe(953), depois(100));
      // 954: recebeu OUTRA campanha (na forma SEM o 9) entre a 1ª entrega e o pedido → o pedido é dela.
      await q(`insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, status, enviada_em, entregue_em) values ($1, $2, $3, 'entregue', $4, $4)`, [
        conta,
        outraCamp,
        tel(954, true),
        depois(20),
      ]);
      await comprar(await contatoDe(954), depois(25));
    });

    it('conta da 1ª entrega, em até N dias, com o último toque (também pela outra forma do celular)', async () => {
      expect(await ctx.comConta(conta, (db) => vendasDoControle(db as never, conta, camp, 3))).toEqual({
        pessoas: 6,
        compradores: 2,
        pedidos: 3,
        faturamentoCentavos: 6000,
      });
      // Em 5 dias o 953 entra.
      expect((await ctx.comConta(conta, (db) => vendasDoControle(db as never, conta, camp, 5))).compradores).toBe(3);
    });

    it('sem entrega ainda: o grupo, sem compras; outra conta não vê', async () => {
      const semEntrega = await novaCampanha(conta, 10, 'agendada');
      await q(`insert into campanha_controle (conta_id, campanha_id, contato_id, telefone_e164) values ($1, $2, $3, $4)`, [conta, semEntrega, await contatoDe(950), tel(950)]);
      expect(await ctx.comConta(conta, (db) => vendasDoControle(db as never, conta, semEntrega, 3))).toEqual({ pessoas: 1, compradores: 0, pedidos: 0, faturamentoCentavos: 0 });
      expect(await ctx.comConta(outraConta, (db) => vendasDoControle(db as never, outraConta, camp, 3))).toEqual({ pessoas: 0, compradores: 0, pedidos: 0, faturamentoCentavos: 0 });
    });

    it('a conversão da campanha traz a comparação, e o resumo o tamanho do grupo', async () => {
      const r = await ctx.comConta(conta, () => servico.conversao(conta, camp, '3'));
      expect(r.controle).toMatchObject({ percentual: 10, pessoas: 6, compradores: 2, taxaControle: 2 / 6, grupoPequeno: true });
      const resumo = await ctx.comConta(conta, () => servico.detalhe(conta, camp));
      expect(resumo.grupoDeControle).toEqual({ percentual: 10, pessoas: 6 });
      // O total é só de quem recebe: o grupo de controle fica fora.
      expect(resumo.total).toBe(4);
      const semGrupo = await ctx.comConta(conta, () => servico.detalhe(conta, outraCamp));
      expect(semGrupo.grupoDeControle).toBeNull();
    });
  });

  describe('a edição', () => {
    it('ligar o grupo de controle sem escolher o público de novo: recusa (o sorteio é da montagem)', async () => {
      const camp = await novaCampanha(conta);
      await expect(ctx.comConta(conta, () => servico.editar(conta, randomUUID(), camp, { grupoDeControle: true } as never))).rejects.toThrow(
        /escolha o público de novo/,
      );
    });

    it('depois de disparada: o grupo de controle não muda', async () => {
      const camp = await novaCampanha(conta, 10, 'pausada');
      await expect(ctx.comConta(conta, () => servico.editar(conta, randomUUID(), camp, { grupoDeControle: false } as never))).rejects.toThrow(
        /já foi disparada/,
      );
    });
  });
});
