/**
 * Os públicos pela conversão (plano de conversão, F2) contra o Postgres de
 * verdade, como `regemcast_app` (RLS valendo): "Recebeu campanha", "Comprou
 * depois da campanha" (sim e não, com a janela ainda aberta de fora) e "Dias
 * até comprar", nas campanhas dos últimos N dias (pelo dia, no fuso da conta)
 * ou numa campanha só; o celular nas duas formas; o último toque; e a prova de
 * que o público "comprou em até N dias depois da campanha X" tem o MESMO tamanho
 * do "Compraram" da campanha X no bloco "Vendas depois da campanha" (F1, V74).
 *
 * Precisa de um banco DESCARTÁVEL com as migrations; sem as duas variáveis,
 * pula (o CI não tem banco): REGEMCAST_TESTE_PG_URL (como regemcast_app) e
 * REGEMCAST_TESTE_PG_SUPER (o dono do banco, só para montar os dados).
 * Telefones visivelmente fictícios (V34).
 */
jest.mock('../../config/env', () => ({ env: {} }));

import { BadRequestException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { totaisDaConversao } from '../campanha/conversao.consulta';
import { contextoDasRegras, origemDoPublico } from './origem-do-publico';
import { PublicoSalvoService } from './publico-salvo.service';
import { expressaoDasRegras, validarRegras } from './regras-do-publico';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

const FUSO = 'America/Sao_Paulo';
const H = 3_600_000;
const DIA = 24 * H;

/** Celulares fictícios (com o 9); as formas sem o 9 que o teste usa. */
const TEL = {
  ana: '5521960000301',
  bia: '5521960000302',
  biaSem9: '552160000302',
  caio: '5521960000303',
  davi: '5521960000304',
  eva: '5521960000305',
  fabi: '5521960000306',
  gil: '5521960000307',
  hugo: '5521960000308',
  iara: '5521960000309',
  iaraSem9: '552160000309',
  joao: '5521960000310',
  kiko: '5521960000311',
  lara: '5521960000312',
} as const;
type Nome = 'ana' | 'bia' | 'caio' | 'davi' | 'eva' | 'fabi' | 'gil' | 'hugo' | 'iara' | 'joao' | 'kiko' | 'lara';

type Regra = { campo: string; comparacao: string; valor: string; periodo?: number; campanha?: string };

/** `AAAA-MM-DD` somando dias a um dia `AAAA-MM-DD`. */
function somarDias(dia: string, n: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

descrever('públicos pela conversão contra o Postgres (F2)', () => {
  let poolApp: Pool;
  let poolSuper: Pool;
  let ctx: ContextoDb;
  let conta: string;
  let outraConta: string;
  let donoId: string;
  let salvos: PublicoSalvoService;
  /** A: "Pizza em dobro", a 10 dias. B: no dia seguinte da A (Davi) e a 50 dias (João). Antiga: 60 a 90 dias. */
  let campA: string;
  let campB: string;
  let campAntiga: string;
  let campRascunho: string;
  let campDeFora: string;
  const nomePorContato = new Map<string, Nome>();

  const q = (texto: string, valores: unknown[] = []) => poolSuper.query(texto, valores);

  async function novaConta(): Promise<string> {
    const id = randomUUID();
    await q('insert into conta (id, nome, status, timezone) values ($1, $2, $3, $4)', [id, 'Lanches Exemplo', 'ativa', FUSO]);
    return id;
  }
  async function novaCampanha(c: string, nome: string, status = 'concluida'): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into campanha (id, conta_id, nome, modelo_nome, modelo_idioma, modelo_categoria, status) values ($1, $2, $3, 'promo', 'pt_BR', 'marketing', $4)`,
      [id, c, nome, status],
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
  async function contato(c: string, tel: string, nome?: Nome): Promise<string> {
    const id = randomUUID();
    await q(`insert into contato (id, conta_id, telefone_e164, consentimento_origem, consentimento_em) values ($1, $2, $3, 'declarado', now())`, [id, c, tel]);
    if (nome) nomePorContato.set(id, nome);
    return id;
  }
  async function compra(c: string, contatoId: string, quando: Date, centavos = 3000) {
    await q(
      `insert into compra (conta_id, contato_id, fonte, id_externo, feita_em, valor_centavos) values ($1, $2, 'cardapioweb', $3, $4, $5)`,
      [c, contatoId, randomUUID(), quando, centavos],
    );
  }

  /** Quem cumpre as regras, pelo nome, em ordem. */
  async function quem(regras: Regra[], c = conta): Promise<Nome[]> {
    const v = validarRegras(regras);
    if ('erro' in v) throw new Error(v.erro);
    return ctx.comConta(c, async (db) => {
      const r = await db.execute(sql`
        select contato.id from contato
         where contato.conta_id = ${c} and ${expressaoDasRegras(v.regras, await contextoDasRegras(db, c))}`);
      return (r.rows as Array<{ id: string }>).map((x) => nomePorContato.get(x.id) ?? ('de fora' as Nome)).sort();
    });
  }
  const naConta = <T>(fn: () => Promise<T>) => ctx.comConta(conta, fn);

  beforeAll(async () => {
    poolApp = new Pool({ connectionString: URL_APP, max: 4 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 3 });
    ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);
    salvos = new PublicoSalvoService(ctx, new AuditoriaService(ctx));

    conta = await novaConta();
    outraConta = await novaConta();
    donoId = randomUUID();
    await q(
      `insert into usuario (id, conta_id, nome, email, senha_hash, papel, status) values ($1, $2, 'Paula Exemplo', $3, 'x', 'dono', 'ativo')`,
      [donoId, conta, `dono-${donoId.slice(0, 8)}@exemplo.test`],
    );
    const hoje = ((await q(`select (now() at time zone $1)::date::text as d`, [FUSO])).rows[0] as { d: string }).d;
    const agora = Date.now();
    const antes = (ms: number) => new Date(agora - ms);

    campA = await novaCampanha(conta, 'Pizza em dobro');
    campB = await novaCampanha(conta, 'Combo da semana');
    campAntiga = await novaCampanha(conta, 'Volta às aulas');
    campRascunho = await novaCampanha(conta, 'Rascunho', 'rascunho');
    const A = antes(10 * DIA);

    // Ana: recebeu a A há 10 dias; comprou 2 h depois (1º dia).
    const ana = await contato(conta, TEL.ana, 'ana');
    await entregar(conta, campA, TEL.ana, A);
    await compra(conta, ana, new Date(A.getTime() + 2 * H));
    // Bia: a A foi COM o 9; o contato está SEM o 9. Comprou 50 h depois (3º dia).
    const bia = await contato(conta, TEL.biaSem9, 'bia');
    await entregar(conta, campA, TEL.bia, A);
    await compra(conta, bia, new Date(A.getTime() + 50 * H));
    // Caio: recebeu a A e não comprou.
    await contato(conta, TEL.caio, 'caio');
    await entregar(conta, campA, TEL.caio, A);
    // Davi: a A e, 24 h depois, a B; comprou 30 h depois da A → é da B (último toque), no 1º dia dela.
    const davi = await contato(conta, TEL.davi, 'davi');
    await entregar(conta, campA, TEL.davi, A);
    await entregar(conta, campB, TEL.davi, new Date(A.getTime() + 24 * H), 'lida');
    await compra(conta, davi, new Date(A.getTime() + 30 * H));
    // Eva: a A chegou há 1 hora e ela ainda não comprou — a janela não acabou.
    await contato(conta, TEL.eva, 'eva');
    await entregar(conta, campA, TEL.eva, antes(H));
    // Fabi: a A falhou; a compra dela não é de campanha.
    const fabi = await contato(conta, TEL.fabi, 'fabi');
    await entregar(conta, campA, TEL.fabi, null, 'falhou');
    await compra(conta, fabi, new Date(A.getTime() + 2 * H));
    // Gil: a antiga há 90 dias; comprou no dia seguinte.
    const gil = await contato(conta, TEL.gil, 'gil');
    const G = antes(90 * DIA);
    await entregar(conta, campAntiga, TEL.gil, G);
    await compra(conta, gil, new Date(G.getTime() + 20 * H));
    // Hugo: nenhuma campanha; comprou ontem.
    const hugo = await contato(conta, TEL.hugo, 'hugo');
    await compra(conta, hugo, antes(DIA));
    // Iara: a A nas DUAS formas do celular; comprou 5 h depois — conta uma vez.
    const iara = await contato(conta, TEL.iara, 'iara');
    await entregar(conta, campA, TEL.iara, A);
    await entregar(conta, campA, TEL.iaraSem9, A);
    await compra(conta, iara, new Date(A.getTime() + 5 * H));
    // João: a B há 50 dias; comprou 40 dias depois — fora até da janela maior (30).
    const joao = await contato(conta, TEL.joao, 'joao');
    const J = antes(50 * DIA);
    await entregar(conta, campB, TEL.joao, J);
    await compra(conta, joao, new Date(J.getTime() + 40 * DIA));
    // Kiko e Lara: a antiga no limite dos 60 dias, pelo dia no fuso da conta.
    await contato(conta, TEL.kiko, 'kiko');
    await entregar(conta, campAntiga, TEL.kiko, new Date(`${somarDias(hoje, -60)}T00:30:00-03:00`));
    await contato(conta, TEL.lara, 'lara');
    await entregar(conta, campAntiga, TEL.lara, new Date(`${somarDias(hoje, -61)}T23:30:00-03:00`));

    // A outra conta: o mesmo celular da Ana, uma campanha e uma compra — nunca entram aqui.
    campDeFora = await novaCampanha(outraConta, 'Promo de fora');
    const deFora = await contato(outraConta, TEL.ana);
    await entregar(outraConta, campDeFora, TEL.ana, A);
    await compra(outraConta, deFora, new Date(A.getTime() + H));
  });

  afterAll(async () => {
    await poolApp.end();
    await poolSuper.end();
  });

  describe('nas campanhas dos últimos dias', () => {
    it('recebeu: a mensagem que chegou, no período pelo dia do fuso; "não" pega quem ficou de fora', async () => {
      expect(await quem([{ campo: 'conv_recebeu', comparacao: '=', valor: '60' }])).toEqual([
        'ana', 'bia', 'caio', 'davi', 'eva', 'iara', 'joao', 'kiko',
      ]);
      expect(await quem([{ campo: 'conv_recebeu', comparacao: '!=', valor: '60' }])).toEqual(['fabi', 'gil', 'hugo', 'lara']);
      expect(await quem([{ campo: 'conv_recebeu', comparacao: '=', valor: '120' }])).toEqual([
        'ana', 'bia', 'caio', 'davi', 'eva', 'gil', 'iara', 'joao', 'kiko', 'lara',
      ]);
    });

    it('comprou no 1º dia: as 24 h depois da entrega, com o último toque', async () => {
      expect(await quem([{ campo: 'conv_comprou', comparacao: '=', valor: '1' }])).toEqual(['ana', 'davi', 'iara']);
    });

    it('comprou em até 3 dias: entra quem comprou no 3º dia', async () => {
      expect(await quem([{ campo: 'conv_comprou', comparacao: '=', valor: '3' }])).toEqual(['ana', 'bia', 'davi', 'iara']);
    });

    it('não comprou: só quem já teve a janela inteira (Eva recebeu há 1 hora e fica de fora)', async () => {
      expect(await quem([{ campo: 'conv_comprou', comparacao: '!=', valor: '3' }])).toEqual(['caio', 'joao', 'kiko']);
    });

    it('o período muda as campanhas que contam', async () => {
      expect(await quem([{ campo: 'conv_comprou', comparacao: '=', valor: '3', periodo: 120 }])).toEqual([
        'ana', 'bia', 'davi', 'gil', 'iara',
      ]);
      expect(await quem([{ campo: 'conv_comprou', comparacao: '!=', valor: '3', periodo: 120 }])).toEqual(['caio', 'joao', 'kiko', 'lara']);
    });

    it('dias até comprar: o dia do primeiro pedido; quem não comprou em 30 dias não tem o dado', async () => {
      expect(await quem([{ campo: 'conv_dias', comparacao: '<=', valor: '2' }])).toEqual(['ana', 'davi', 'iara']);
      expect(await quem([{ campo: 'conv_dias', comparacao: '=', valor: '3' }])).toEqual(['bia']);
      expect(await quem([{ campo: 'conv_dias', comparacao: '>=', valor: '1' }])).toEqual(['ana', 'bia', 'davi', 'iara']);
    });

    it('junta com as outras regras ("e")', async () => {
      expect(
        await quem([
          { campo: 'conv_recebeu', comparacao: '=', valor: '60' },
          { campo: 'conv_comprou', comparacao: '!=', valor: '1' },
        ]),
      ).toEqual(['bia', 'caio', 'joao', 'kiko']);
    });

    it('a outra conta só vê o que é dela', async () => {
      expect(await quem([{ campo: 'conv_comprou', comparacao: '=', valor: '1' }], outraConta)).toEqual(['de fora']);
    });
  });

  describe('numa campanha só', () => {
    it('o pedido que teve outra campanha no meio não é desta', async () => {
      expect(await quem([{ campo: 'conv_comprou', comparacao: '=', valor: '3', campanha: campA }])).toEqual(['ana', 'bia', 'iara']);
      expect(await quem([{ campo: 'conv_comprou', comparacao: '=', valor: '1', campanha: campB }])).toEqual(['davi']);
      expect(await quem([{ campo: 'conv_comprou', comparacao: '!=', valor: '3', campanha: campA }])).toEqual(['caio', 'davi']);
      expect(await quem([{ campo: 'conv_dias', comparacao: '<=', valor: '3', campanha: campA }])).toEqual(['ana', 'bia', 'iara']);
    });

    it.each([1, 3, 5, 10, 30])('janela de %i dia(s): o público tem o tamanho do "Compraram" da F1, em cada campanha', async (janela) => {
      const totais = await ctx.comConta(conta, (db) => totaisDaConversao(db as never, conta, [campA, campB, campAntiga], janela));
      for (const c of [campA, campB, campAntiga]) {
        const publico = await quem([{ campo: 'conv_comprou', comparacao: '=', valor: String(janela), campanha: c }]);
        expect(publico.length).toBe(totais.get(c)?.compradores ?? 0);
      }
    });
  });

  describe('a campanha da regra', () => {
    const daRegra = (campanha: string) => [{ campo: 'conv_comprou', comparacao: '=' as const, valor: '3', campanha }];

    it('a campanha aparece pelo nome no público da campanha', async () => {
      const o = await naConta(() => origemDoPublico(ctx.db, conta, { origem: 'regras', regras: daRegra(campA) }));
      expect(o.nome).toBe('Comprou em até 3 dias depois da campanha “Pizza em dobro”');
      expect(o.regras?.regras).toEqual(daRegra(campA));
    });

    it.each([
      ['um rascunho', () => campRascunho],
      ['a campanha de outra conta', () => campDeFora],
      ['um id que não existe', () => randomUUID()],
    ])('recusa %s', async (_caso, id) => {
      const pedido = naConta(() => origemDoPublico(ctx.db, conta, { origem: 'regras', regras: daRegra(id()) }));
      await expect(pedido).rejects.toBeInstanceOf(BadRequestException);
      await expect(naConta(() => origemDoPublico(ctx.db, conta, { origem: 'regras', regras: daRegra(id()) }))).rejects.toThrow(
        'Regra 1: a campanha escolhida não está entre as campanhas já disparadas desta conta. Escolha outra.',
      );
    });

    it('o público salvo grava o escopo, mostra o nome e conta quem pode receber', async () => {
      const criado = await naConta(() =>
        salvos.criar(conta, donoId, {
          nome: 'Compraram a pizza',
          regras: [
            { campo: 'conv_comprou', comparacao: '=', valor: '3', campanha: campA },
            { campo: 'conv_recebeu', comparacao: '=', valor: '60' },
          ],
        }),
      );
      expect(criado.regras).toEqual([
        { campo: 'conv_comprou', comparacao: '=', valor: '3', campanha: campA },
        { campo: 'conv_recebeu', comparacao: '=', valor: '60' },
      ]);
      expect(criado.resumo).toEqual([
        'Comprou em até 3 dias depois da campanha “Pizza em dobro”',
        'Recebeu campanha nos últimos 60 dias',
      ]);
      expect(criado.total).toBe(3);
      expect(criado.problema).toBeNull();
      await expect(
        naConta(() => salvos.criar(conta, donoId, { nome: 'Do rascunho', regras: daRegra(campRascunho) })),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        naConta(() => salvos.editar(conta, donoId, criado.id, { regras: daRegra(campDeFora) })),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('o público salvo cuja campanha deixou de valer mostra o problema e não conta', async () => {
      const criado = await naConta(() => salvos.criar(conta, donoId, { nome: 'Da antiga', regras: daRegra(campAntiga) }));
      expect(criado.problema).toBeNull();
      await q(`update campanha set status = 'rascunho' where id = $1`, [campAntiga]);
      try {
        const { publicos } = await naConta(() => salvos.listar(conta));
        const lido = publicos.find((p) => p.id === criado.id)!;
        expect(lido.total).toBeNull();
        expect(lido.problema).toContain('Regra 1: a campanha escolhida não está mais entre as campanhas já disparadas');
        expect(lido.resumo).toEqual(['Comprou em até 3 dias depois da campanha escolhida']);
      } finally {
        await q(`update campanha set status = 'concluida' where id = $1`, [campAntiga]);
      }
    });
  });
});
