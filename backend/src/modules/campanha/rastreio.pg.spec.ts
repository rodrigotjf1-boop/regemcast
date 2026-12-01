/**
 * Plano de conversão, F4 — o cupom e a origem do link contra o Postgres de
 * verdade, como `regemcast_app` (RLS valendo): a gravação pelo caminho das
 * integrações (`gravarCompras`, um parâmetro por cupom), a conta "pela
 * campanha" (cupom OU origem, de quem recebeu, na janela, sem o último toque,
 * com o que também cai numa campanha mais nova e o que foi lido antes da 054),
 * as origens que já apareceram e o serviço que grava o rastreio da campanha.
 * F4b: a regra "Comprou com o cupom ou o link da campanha" do Montar com regras
 * dá as MESMAS pessoas que "Pela campanha" (V74), e a lista do público salvo
 * conta com ela.
 *
 * Precisa de um banco DESCARTÁVEL com as migrations; sem as duas variáveis,
 * pula (o CI não tem banco): REGEMCAST_TESTE_PG_URL (como regemcast_app) e
 * REGEMCAST_TESTE_PG_SUPER (o dono do banco, só para montar os dados).
 * Telefones visivelmente fictícios (V34).
 */
jest.mock('../../config/env', () => ({ env: {} }));

import { NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { gravarCompras } from '../contato/compras';
import { contextoDasRegras } from '../contato/origem-do-publico';
import { PublicoSalvoService } from '../contato/publico-salvo.service';
import { expressaoDasRegras, type RegraDoPublico } from '../contato/regras-do-publico';
import { CampanhaService } from './campanha.service';
import { origensDoLink, pelaCampanha } from './conversao.consulta';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

const H = 3_600_000;
const D = 24 * H;
const AGORA = Date.now();
const ha = (ms: number) => new Date(AGORA - ms);
/** A entrega da campanha K: 10 dias atrás (a janela de 3 dias já fechou). */
const T = ha(10 * D);
const depois = (horas: number) => new Date(T.getTime() + horas * H);

const TEL = {
  ana: '5521970000501',
  bia: '5521970000502',
  biaSem9: '552170000502',
  caio: '5521970000503',
  davi: '5521970000504',
  eva: '5521970000505',
  fabi: '5521970000506',
  gil: '5521970000507',
  hugo: '5521970000508',
} as const;

descrever('cupom e origem do link (F4) contra o Postgres', () => {
  let poolApp: Pool;
  let poolSuper: Pool;
  let ctx: ContextoDb;
  let servico: CampanhaService;
  const registrar = jest.fn();
  let conta: string;
  let outraConta: string;
  let campK: string;
  let campL: string;
  const contatos = new Map<string, string>();

  const q = (texto: string, valores: unknown[] = []) => poolSuper.query(texto, valores);
  const naConta = <T>(c: string, fn: (db: never) => Promise<T>) => ctx.comConta(c, (db) => fn(db as never));

  async function novaConta(): Promise<string> {
    const id = randomUUID();
    await q('insert into conta (id, nome, status) values ($1, $2, $3)', [id, 'Lanches Exemplo', 'ativa']);
    return id;
  }
  async function novaCampanha(c: string, envio: unknown = null): Promise<string> {
    const id = randomUUID();
    await q(
      `insert into campanha (id, conta_id, nome, modelo_nome, modelo_idioma, modelo_categoria, status, envio)
       values ($1, $2, 'Promo', 'promo', 'pt_BR', 'MARKETING', 'concluida', $3)`,
      [id, c, envio === null ? null : JSON.stringify(envio)],
    );
    return id;
  }
  async function entregar(c: string, campanhaId: string, tel: string, quando: Date) {
    await q(
      `insert into campanha_destinatario (conta_id, campanha_id, telefone_e164, status, enviada_em, entregue_em)
       values ($1, $2, $3, 'entregue', $4, $4)`,
      [c, campanhaId, tel, quando],
    );
  }
  async function contato(c: string, tel: string): Promise<string> {
    const id = randomUUID();
    await q(`insert into contato (id, conta_id, telefone_e164, consentimento_origem, consentimento_em) values ($1, $2, $3, 'declarado', now())`, [id, c, tel]);
    return id;
  }
  /** Uma compra pelo caminho das integrações, como o Cardápio Web grava (com cupons e origem). */
  async function comprar(c: string, contatoId: string, quando: Date, rastreio: { cupons?: string[] | null; origem?: string | null }, fonte: 'cardapioweb' | 'regem' = 'cardapioweb') {
    const idExterno = randomUUID();
    await naConta(c, (db) =>
      gravarCompras(db, c, fonte, [
        {
          contatoId,
          compra: { idExterno, feitaEm: quando, valorCentavos: 4000, tipo: 'entrega', canal: 'catalog', bairro: null, itens: [], atualizadaNaFonte: quando, ...rastreio },
        },
      ]),
    );
    return idExterno;
  }

  beforeAll(async () => {
    poolApp = new Pool({ connectionString: URL_APP, max: 4 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 3 });
    ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);
    servico = new CampanhaService(ctx, null as never, null as never, { registrar } as never, null as never, null as never, null as never, null as never);

    conta = await novaConta();
    outraConta = await novaConta();
    // K tem o botão "copiar código" com PROMO15; L é uma campanha mais nova.
    campK = await novaCampanha(conta, { cupom: { indice: 0, codigo: 'promo15' } });
    campL = await novaCampanha(conta);

    for (const nome of ['ana', 'caio', 'davi', 'eva', 'fabi', 'gil', 'hugo'] as const) contatos.set(nome, await contato(conta, TEL[nome]));
    contatos.set('bia', await contato(conta, TEL.biaSem9));

    for (const nome of ['ana', 'bia', 'caio', 'davi', 'fabi', 'gil', 'hugo'] as const) await entregar(conta, campK, TEL[nome], T);
    // Davi recebeu também a L, um dia depois.
    await entregar(conta, campL, TEL.davi, depois(24));

    // Ana: o cupom da campanha, 2 h depois.
    await comprar(conta, contatos.get('ana')!, depois(2), { cupons: ['PROMO15'], origem: null });
    // Bia (o contato SEM o 9; a campanha foi COM o 9): pelo link "insta", 10 h depois.
    await comprar(conta, contatos.get('bia')!, depois(10), { cupons: [], origem: 'insta' });
    // Caio: comprou depois, sem cupom nem link — conta em "Compraram", não "pela campanha".
    await comprar(conta, contatos.get('caio')!, depois(5), { cupons: [], origem: null });
    // Davi: o cupom, 30 h depois — já com a L no meio (o último toque daria à L).
    await comprar(conta, contatos.get('davi')!, depois(30), { cupons: ['PROMO15'], origem: null });
    // Eva NÃO recebeu: o cupom dela não conta.
    await comprar(conta, contatos.get('eva')!, depois(3), { cupons: ['PROMO15'], origem: 'insta' });
    // Fabi: o cupom no 4º dia — fora da janela de 3, dentro da de 5.
    await comprar(conta, contatos.get('fabi')!, depois(80), { cupons: ['PROMO15'], origem: null });
    // Gil: pedido do Cardápio Web lido ANTES da 054 (sem a informação).
    await comprar(conta, contatos.get('gil')!, depois(1), { cupons: null, origem: null });
    // Hugo: venda que veio pelo Regem (a fonte não informa cupom): não é "sem informação".
    await comprar(conta, contatos.get('hugo')!, depois(1), {}, 'regem');
  });

  afterAll(async () => {
    await poolApp.end();
    await poolSuper.end();
  });

  it('grava os cupons um parâmetro por código (qualquer caractere), vazio ≠ nulo, e a regravação troca', async () => {
    const outro = await contato(conta, '5521970000599');
    const id = await comprar(conta, outro, ha(D), { cupons: ["A'B,C}", 'X"Y'], origem: 'Bio Insta' });
    const lido = async () =>
      (await q(`select cupons, origem from compra where conta_id = $1 and id_externo = $2`, [conta, id])).rows[0] as { cupons: string[] | null; origem: string | null };
    expect(await lido()).toEqual({ cupons: ["A'B,C}", 'X"Y'], origem: 'Bio Insta' });
    // A mesma compra relida na fonte (mais nova): o cupom e a origem vêm da nova leitura.
    await naConta(conta, (db) =>
      gravarCompras(db, conta, 'cardapioweb', [
        {
          contatoId: outro,
          compra: { idExterno: id, feitaEm: ha(D), valorCentavos: 4000, tipo: 'entrega', canal: 'catalog', bairro: null, itens: [], atualizadaNaFonte: ha(H), cupons: [], origem: null },
        },
      ]),
    );
    expect(await lido()).toEqual({ cupons: [], origem: null });
    // Sem cupom informado pela fonte (Regem): nulo, não vazio.
    const r = (await q(`select cupons from compra where conta_id = $1 and fonte = 'regem'`, [conta])).rows[0] as { cupons: string[] | null };
    expect(r.cupons).toBeNull();
  });

  it('pela campanha: cupom OU origem, de quem recebeu, na janela, sem o último toque', async () => {
    const p = await naConta(conta, (db) => pelaCampanha(db, conta, campK, 3, { cupom: 'PROMO15', origem: 'insta' }));
    // Ana (cupom), Bia (origem, pela outra forma do celular) e Davi (cupom, com a L no meio).
    expect(p).toEqual({
      pedidos: 3,
      compradores: 3,
      faturamentoCentavos: 12_000,
      porCupom: 2,
      porOrigem: 1,
      tambemEmOutra: 1,
      semInformacao: 1,
    });
  });

  it('a janela muda o que conta; só a origem; nada informado', async () => {
    expect((await naConta(conta, (db) => pelaCampanha(db, conta, campK, 5, { cupom: 'PROMO15', origem: null }))).pedidos).toBe(3); // Ana, Davi, Fabi
    expect((await naConta(conta, (db) => pelaCampanha(db, conta, campK, 3, { cupom: null, origem: 'insta' }))).pedidos).toBe(1); // Bia
    const nada = await naConta(conta, (db) => pelaCampanha(db, conta, campK, 3, { cupom: null, origem: null }));
    expect(nada).toMatchObject({ pedidos: 0, porCupom: 0, porOrigem: 0, semInformacao: 1 });
  });

  it('a outra conta não vê nada desta', async () => {
    const p = await naConta(outraConta, (db) => pelaCampanha(db, outraConta, campK, 3, { cupom: 'PROMO15', origem: 'insta' }));
    expect(p).toMatchObject({ pedidos: 0, semInformacao: 0 });
  });

  it('as origens que já apareceram: da mais usada, só desta conta e dos últimos dias', async () => {
    const c = await novaConta();
    const k = await contato(c, '5521970000601');
    for (let i = 0; i < 3; i++) await comprar(c, k, ha((i + 1) * H), { cupons: [], origem: 'insta' });
    await comprar(c, k, ha(2 * D), { cupons: [], origem: 'Bio Insta' });
    await comprar(c, k, ha(100 * D), { cupons: [], origem: 'antiga' });
    const k2 = await contato(outraConta, '5521970000602');
    await comprar(outraConta, k2, ha(H), { cupons: [], origem: 'de outra conta' });
    const o = await naConta(c, (db) => origensDoLink(db, c, 90));
    expect(o.map((x) => [x.origem, x.pedidos])).toEqual([
      ['insta', 3],
      ['Bio Insta', 1],
    ]);
  });

  describe('o serviço (dentro da transação da conta, como o pedido)', () => {
    const naTransacao = <T>(c: string, fn: () => Promise<T>) => ctx.comConta(c, () => fn());

    it('grava o cupom normalizado e a origem na grafia dos pedidos; ausente mantém; nulo limpa e volta o do botão', async () => {
      registrar.mockClear();
      const r = await naTransacao(conta, () => servico.definirRastreio(conta, randomUUID(), campK, { cupom: ' sexta 10 ', origem: 'INSTA' }));
      expect(r).toEqual({ cupom: 'SEXTA10', cupomDoBotao: false, origem: 'insta' });
      const linha = (await q(`select rastreio_cupom, rastreio_origem from campanha where id = $1`, [campK])).rows[0];
      expect(linha).toEqual({ rastreio_cupom: 'SEXTA10', rastreio_origem: 'insta' });
      expect(registrar).toHaveBeenCalledWith(
        expect.objectContaining({ acao: 'campanha.rastreio', entidadeId: campK, detalhe: { de: { cupom: null, origem: null }, para: { cupom: 'SEXTA10', origem: 'insta' } } }),
      );

      expect(await naTransacao(conta, () => servico.definirRastreio(conta, randomUUID(), campK, {}))).toEqual({ cupom: 'SEXTA10', cupomDoBotao: false, origem: 'insta' });
      // Origem que nunca apareceu fica como digitada.
      expect((await naTransacao(conta, () => servico.definirRastreio(conta, randomUUID(), campK, { origem: 'Panfleto' }))).origem).toBe('Panfleto');
      expect(await naTransacao(conta, () => servico.definirRastreio(conta, randomUUID(), campK, { cupom: null, origem: '' }))).toEqual({
        cupom: 'PROMO15',
        cupomDoBotao: true,
        origem: null,
      });
    });

    it('campanha de outra conta: 404, nada gravado', async () => {
      await expect(naTransacao(outraConta, () => servico.definirRastreio(outraConta, randomUUID(), campK, { cupom: 'X' }))).rejects.toBeInstanceOf(NotFoundException);
      const linha = (await q(`select rastreio_cupom from campanha where id = $1`, [campK])).rows[0];
      expect(linha.rastreio_cupom).toBeNull();
    });

    it('a conversão da campanha traz o rastreio e os pedidos pela campanha', async () => {
      await naTransacao(conta, () => servico.definirRastreio(conta, randomUUID(), campK, { cupom: null, origem: 'insta' }));
      const r = await naTransacao(conta, () => servico.conversao(conta, campK, '3'));
      expect(r.rastreio).toEqual({
        cupom: 'PROMO15',
        cupomDoBotao: true,
        origem: 'insta',
        pedidos: 3,
        compradores: 3,
        faturamentoCentavos: 12_000,
        porCupom: 2,
        porOrigem: 1,
        tambemEmOutra: 1,
        semInformacao: 1,
      });
      // "Compraram" (último toque) continua a conta da F1: Ana, Bia, Caio, Gil, Hugo — Davi foi para a L.
      expect(r.compradores).toBe(5);
    });
  });

  describe('F4b — a regra "Comprou com o cupom ou o link da campanha"', () => {
    // Aqui a K tem o cupom do botão (PROMO15) e a origem "insta" (o último teste do serviço deixou assim).
    const quem = async (regras: RegraDoPublico[]) =>
      naConta(conta, async (db: { execute: (s: unknown) => Promise<{ rows: Array<{ tel: string }> }> }) => {
        const ctx = await contextoDasRegras(db as never, conta, regras);
        const r = await db.execute(sql`
          select contato.telefone_e164 as tel from contato
           where contato.conta_id = ${conta} and contato.opt_out = false and ${expressaoDasRegras(regras, ctx)}
           order by 1`);
        return r.rows.map((l) => l.tel);
      });

    it('"sim" da campanha K dá as mesmas pessoas que "Pela campanha" (V74)', async () => {
      const pela = await naConta(conta, (db) => pelaCampanha(db, conta, campK, 3, { cupom: 'PROMO15', origem: 'insta' }));
      const sim = await quem([{ campo: 'conv_rastreio', comparacao: '=', valor: '3', campanha: campK }]);
      expect(sim).toEqual([TEL.biaSem9, TEL.ana, TEL.davi].sort());
      expect(sim).toHaveLength(pela.compradores);
    });

    it('"não": quem recebeu a K, com a janela terminada, sem cupom nem link; campanha sem cupom nem link não entra', async () => {
      // M: sem cupom e sem link, entregue ao Zeca há 10 dias — não é campanha "rastreada".
      const campM = await novaCampanha(conta);
      await contato(conta, '5521970000520');
      await entregar(conta, campM, '5521970000520', T);
      const nao = await quem([{ campo: 'conv_rastreio', comparacao: '!=', valor: '3', periodo: 60 }]);
      expect(nao).toEqual([TEL.caio, TEL.fabi, TEL.gil, TEL.hugo].sort());
      // Em até 5 dias a Fabi (cupom no 4º dia) passa para o "sim".
      const sim5 = await quem([{ campo: 'conv_rastreio', comparacao: '=', valor: '5', periodo: 60 }]);
      expect(sim5).toEqual([TEL.biaSem9, TEL.ana, TEL.davi, TEL.fabi].sort());
    });

    it('o público salvo com a regra conta as mesmas pessoas na lista', async () => {
      const id = randomUUID();
      await q(`insert into publico_salvo (id, conta_id, nome, nome_chave, regras) values ($1, $2, 'Pelo cupom', $3, $4)`, [
        id,
        conta,
        `pelo cupom ${id.slice(0, 8)}`,
        JSON.stringify([{ campo: 'conv_rastreio', comparacao: '=', valor: '3', campanha: campK }]),
      ]);
      const salvos = new PublicoSalvoService(ctx, { registrar: jest.fn() } as never);
      const { publicos } = await ctx.comConta(conta, () => salvos.listar(conta));
      const p = publicos.find((x) => x.id === id);
      expect(p).toMatchObject({ total: 3, problema: null });
      expect(p?.resumo).toEqual(['Comprou com o cupom ou o link em até 3 dias depois da campanha “Promo”']);
    });
  });
});
