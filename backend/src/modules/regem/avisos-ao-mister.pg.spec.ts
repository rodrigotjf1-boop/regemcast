/**
 * OS AVISOS AO MISTER de ponta a ponta: o Postgres de verdade como `regemcast_app` (a RLS valendo), a rotina
 * com o relógio na mão e a porta do Regem de mentira num servidor HTTP de verdade (`regem-do-mister.teste.ts`).
 *
 * Precisa de um banco DESCARTÁVEL com as migrations aplicadas; sem as duas variáveis, pula (o CI não tem banco):
 * REGEMCAST_TESTE_PG_URL (como regemcast_app) e REGEMCAST_TESTE_PG_SUPER (o dono do banco).
 */
jest.mock('../../config/env', () => ({
  env: {
    integracoes: { regemUrl: 'https://regem.exemplo/api/v1', chave: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=' },
    mercadoPago: { carenciaDias: 5 },
  },
}));

import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { env } from '../../config/env';
import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { cifrarToken } from '../meta/cripto';
import { PERMISSAO_DO_MISTER } from './avisos-ao-mister.regras';
import { AvisosAoMisterService } from './avisos-ao-mister.service';
import { EMPRESA, LIGACAO, RegemDoMister, problema } from './regem-do-mister.teste';
import { RegemCliente } from './regem.cliente';
import { RegemService } from './regem.service';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

const DMS_ID = 'https://id.exemplo/oidc';
const LEITURAS = ['clientes.ler', 'pedidos.ler', 'clientes.telefone.ler'];
const OUTRA_EMPRESA = '00000000-0000-4000-8000-00000000e002';
const MIN = 60_000;
const INICIO = Date.parse('2027-03-05T17:00:00.000Z');

descrever('avisos ao Mister (Postgres)', () => {
  const ENV = ['AVISOS_AO_MISTER', 'REGEM_CLIQUE', 'REGEM_API_URL', 'REGEM_APP_URL', 'APP_URL', 'DMS_ID_EMISSOR', 'HUB_APLICATIVO', 'HUB_SEGREDO'] as const;
  const antes = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  const regem = new RegemDoMister();
  const redeDeVerdade = global.fetch;
  const contas: string[] = [];
  let poolApp: Pool;
  let poolSuper: Pool;
  let ctx: ContextoDb;
  let agora: number;
  let tokens: string[];
  let avisos: AvisosAoMisterService;
  let log: jest.SpyInstance;

  /** Uma cópia da API: a rotina com o próprio cliente (o token guardado é dela). */
  function copiaDaApi(): AvisosAoMisterService {
    const a = new AvisosAoMisterService(ctx, new RegemCliente());
    a.agora = () => new Date(agora);
    return a;
  }

  /** Uma conta ligada à empresa no Regem pelo clique, com a permissão dos avisos. */
  async function conta(o: { escopos?: string[]; origem?: 'clique' | 'chave'; credencial?: string } = {}): Promise<string> {
    const contaId = randomUUID();
    contas.push(contaId);
    await poolSuper.query(`insert into conta (id, nome, status) values ($1, 'Hamburgueria Exemplo', 'ativa')`, [contaId]);
    await poolSuper.query(
      `insert into integracao_regem (conta_id, credencial_cifrada, empresa_id, empresa_nome, escopos, ligada_em, origem)
       values ($1, $2, $3, 'Hamburgueria Exemplo', $4, now(), $5)`,
      [contaId, o.credencial ?? cifrarToken(LIGACAO, env.integracoes.chave), EMPRESA, o.escopos ?? [...LEITURAS, PERMISSAO_DO_MISTER], o.origem ?? 'clique'],
    );
    return contaId;
  }

  /** Um pedido de aprovação nascido agora, com o prazo de 24 horas. */
  async function pedido(contaId: string, o: { nome?: string; moeda?: string; custo?: number | null } = {}): Promise<string> {
    const id = randomUUID();
    const plano = { nome: o.nome ?? 'Combo da sexta', publico: { rotulo: null, destinatarios: 350, aceitaram: 340, impressao: 'x' }, custo: { moeda: o.moeda ?? 'BRL', estimadoCentavos: o.custo === undefined ? 2_380 : o.custo } };
    const resumo = () => randomUUID().replaceAll('-', '').repeat(2);
    await poolSuper.query(
      `insert into acao_pedido (id, conta_id, acao, risco, resumo_plano, plano, aplicativo, token_id, pedido_por, chave_resumo, impressao, criado_em, vence_em, lembrete_em)
       values ($1, $2, 'campanha_disparar', 'R3', $3, $4, 'liame', $5, '{"tipo":"agente"}', $6, $7, $8, $9, $10)`,
      [id, contaId, resumo(), JSON.stringify(plano), randomUUID(), resumo(), resumo(), new Date(agora), new Date(agora + 24 * 60 * MIN), new Date(agora + 12 * 60 * MIN)],
    );
    return id;
  }

  const decidir = (id: string, situacao: 'aprovado' | 'recusado' | 'vencido' | 'cancelado') =>
    poolSuper.query(`update acao_pedido set situacao = $2, decidido_em = now(), decidido_por = 'dono' where id = $1`, [id, situacao]);
  const estado = async (contaId: string) => (await poolSuper.query('select estado from integracao_regem_mister where conta_id = $1', [contaId])).rows[0]?.estado;
  /** O tempo passa e a rotina roda. */
  async function depoisDe(min: number): Promise<void> {
    agora += min * MIN;
    await avisos.volta();
  }
  const conectarDeNovo = (contaId: string) => poolSuper.query('update integracao_regem set ligada_em = now() where conta_id = $1', [contaId]);
  const naTela = async (contaId: string) => {
    const servico = new RegemService(ctx, new RegemCliente(), new AuditoriaService(ctx));
    return (await servico.situacao(contaId)).avisosAoMister;
  };

  beforeAll(async () => {
    await regem.subir();
    Object.assign(process.env, {
      REGEM_CLIQUE: 'true',
      REGEM_API_URL: regem.api,
      REGEM_APP_URL: 'https://app.regem.exemplo',
      APP_URL: 'https://cast.exemplo',
      DMS_ID_EMISSOR: DMS_ID,
      HUB_APLICATIVO: 'app-cast-de-teste',
      HUB_SEGREDO: 'segredo-de-teste-123456',
    });
    poolApp = new Pool({ connectionString: URL_APP, max: 6 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 2 });
    ctx = new ContextoDb(drizzle(poolApp, { schema }));
  });
  afterAll(async () => {
    global.fetch = redeDeVerdade;
    await poolSuper?.query('delete from integracao_regem where conta_id = any($1::uuid[])', [contas]);
    await poolApp?.end();
    await poolSuper?.end();
    await regem.descer();
    for (const [k, v] of Object.entries(antes)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  beforeEach(async () => {
    process.env.AVISOS_AO_MISTER = '1';
    // a rotina olha todas as contas: cada prova começa sem as conexões da anterior
    await poolSuper.query('delete from integracao_regem where conta_id = any($1::uuid[])', [contas]);
    agora = INICIO;
    tokens = [];
    // O DMS ID é de mentira (`t1`, `t2`…); o resto da rede vai de verdade ao Regem local.
    global.fetch = (async (url: string, init: RequestInit) => {
      if (url !== `${DMS_ID}/token`) return redeDeVerdade(url, init);
      tokens.push(new URLSearchParams(String(init.body)).get('scope') ?? '');
      return new Response(JSON.stringify({ access_token: `t${tokens.length}`, expires_in: 3600 }));
    }) as typeof fetch;
    regem.chegou = [];
    regem.tortos = [];
    regem.responder = {};
    regem.agora = () => new Date(agora);
    log = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    avisos = copiaDaApi();
  });
  afterEach(() => {
    log.mockRestore();
    expect(regem.tortos).toEqual([]);
  });

  it('manda assim que o pedido nasce, repete de hora em hora com o mesmo `desde` e encerra quando a pessoa aprova', async () => {
    const c = await conta();
    const atualizada = async () => (await poolSuper.query('select atualizado_em from integracao_regem where conta_id = $1', [c])).rows[0].atualizado_em;
    const conexaoAntes = await atualizada();
    await depoisDe(0);
    expect(regem.chegou).toEqual([]);

    const id = await pedido(c);
    await depoisDe(1);
    expect(regem.envios()).toEqual(['aviso']);
    const primeiro = regem.chegou[0]!;
    expect(primeiro).toMatchObject({ ligacao: LIGACAO, token: 'Bearer t1' });
    expect(tokens).toEqual([PERMISSAO_DO_MISTER]);
    expect(primeiro.corpo).toMatchObject({ chave: `regemcast/campanha/${id}`, tipo: 'campanha.espera_aprovacao', empresa: EMPRESA });
    expect(primeiro.corpo).not.toHaveProperty('loja');
    const vence = new Date(INICIO + 24 * 60 * MIN).toISOString();
    expect(primeiro.corpo.fatos.map((f: { valor: unknown }) => f.valor)).toEqual(['Combo da sexta', 340, 2_380, new Date(INICIO).toISOString(), vence]);
    expect(primeiro.corpo.vence_em).toBe(vence);

    for (let i = 0; i < 59; i++) await depoisDe(1);
    expect(regem.envios()).toEqual(['aviso']);
    // a API reinicia no meio: a hora do último envio está no banco
    avisos = copiaDaApi();
    await depoisDe(1);
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
    const segundo = regem.chegou[1]!.corpo;
    expect(segundo.chave).toBe(primeiro.corpo.chave);
    expect(segundo.fatos[3]).toMatchObject({ valor: new Date(INICIO).toISOString(), lido_em: new Date(agora).toISOString() });
    expect(segundo.numero).not.toBe(primeiro.corpo.numero);

    await decidir(id, 'aprovado');
    await depoisDe(1);
    await depoisDe(1);
    expect(regem.envios()).toEqual(['aviso', 'aviso', 'encerrar resolvido']);
    expect(regem.chegou[2]!.corpo).toEqual({ chave: primeiro.corpo.chave, motivo: 'resolvido' });
    expect(await estado(c)).toEqual({ lojas: {}, abertas: {} });
    // a conexão não foi tocada: a fila da leitura do Regem se ordena por ela
    expect(await atualizada()).toEqual(conexaoAntes);
  });

  it('recusado, cancelado e vencido encerram como cancelado; o prazo que acabou também, antes de a aprovação marcar', async () => {
    const c = await conta();
    for (const situacao of ['recusado', 'cancelado', 'vencido'] as const) {
      const id = await pedido(c);
      await depoisDe(1);
      await decidir(id, situacao);
      await depoisDe(1);
    }
    await pedido(c);
    await depoisDe(1);
    regem.chegou = [];
    await depoisDe(24 * 60);
    await depoisDe(60);
    expect(regem.envios()).toEqual(['encerrar cancelado']);
  });

  it('só o que é da campanha: em dólar vai sem o custo, e nada de quem pediu nem do texto', async () => {
    const c = await conta();
    await pedido(c, { moeda: 'USD', nome: 'Ligue (21) 99999-0000 "já"' });
    await depoisDe(1);
    expect(regem.chegou[0]!.corpo.fatos.map((f: { fato: string }) => f.fato)).toEqual(['campanha_nome', 'pessoas', 'desde', 'vence_em']);
    expect(regem.chegou[0]!.corpo.fatos[0].valor).toBe('Ligue já');
  });

  it('a rede cai no encerrar: a volta seguinte encerra, mesmo com a API reiniciada', async () => {
    const c = await conta();
    const id = await pedido(c);
    await depoisDe(1);
    await decidir(id, 'aprovado');
    regem.responder.encerrar = () => 'cai';
    await depoisDe(1);
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido']);

    regem.responder = {};
    avisos = copiaDaApi();
    await depoisDe(1);
    await depoisDe(1);
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido', 'encerrar resolvido']);
  });

  it('a resposta do primeiro aviso se perde: repete com a mesma chave, e encerra o que talvez entrou', async () => {
    const c = await conta();
    const id = await pedido(c);
    let durante: unknown;
    regem.responder.propostas = async () => {
      durante ??= (await estado(c)).abertas;
      return 'cai' as const;
    };
    await depoisDe(1);
    // anotado antes de mandar: a API que cai no meio do envio ainda sabe o que encerrar
    expect(durante).toEqual({ [`regemcast/campanha/${id}`]: { loja: EMPRESA, desde: new Date(INICIO).toISOString(), enviadaEm: null } });
    await depoisDe(1);
    await decidir(id, 'recusado');
    await depoisDe(1);
    expect(regem.envios()).toEqual(['aviso', 'aviso', 'encerrar cancelado']);
    expect(new Set(regem.chegou.map((x) => x.corpo.chave)).size).toBe(1);
  });

  it('403 permissão retirada: para na hora e esquece o que estava aberto, até conectar de novo', async () => {
    const c = await conta();
    await pedido(c);
    await pedido(c);
    await depoisDe(1);
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
    expect(await naTela(c)).toBe('ligados');
    regem.responder.propostas = () => problema(403, 'permissao-retirada');
    await depoisDe(61);
    expect(regem.envios()).toHaveLength(3);
    expect(await estado(c)).toMatchObject({ lojas: { [EMPRESA]: { parado: { motivo: 'permissao-retirada', em: new Date(agora).toISOString() } } }, abertas: {} });
    expect(await naTela(c)).toBe('sem_permissao');

    regem.responder = {};
    for (let i = 0; i < 5; i++) await depoisDe(60);
    expect(regem.envios()).toHaveLength(3);
    await conectarDeNovo(c);
    expect(await naTela(c)).toBe('ligados');
    await depoisDe(1);
    expect(regem.envios()).toHaveLength(5);
  });

  it('a ligação que não vale mais, a suspensa e a que não abre com a chave de agora param e aparecem na tela', async () => {
    for (const [status, nome] of [[401, 'ligacao-invalida'], [403, 'ligacao-suspensa']] as const) {
      const c = await conta();
      await pedido(c);
      regem.chegou = [];
      regem.responder.propostas = () => problema(status, nome);
      for (const min of [1, 120]) await depoisDe(min);
      expect(regem.envios()).toEqual(['aviso']);
      expect(await naTela(c)).toBe('parados');
    }
    const torta = await conta({ credencial: 'v1:nao:abre:mais' });
    await pedido(torta);
    regem.chegou = [];
    for (const min of [1, 120]) await depoisDe(min);
    expect(regem.chegou).toEqual([]);
    expect(await naTela(torta)).toBe('parados');
  });

  it('404 sem o nome do problema: só no dia seguinte', async () => {
    const c = await conta();
    await pedido(c);
    agora += 20 * 60 * MIN;
    const novo = await pedido(c);
    regem.responder.propostas = () => ({ status: 404, corpo: {} });
    await depoisDe(1);
    for (let i = 0; i < 23; i++) await depoisDe(60);
    expect(regem.envios()).toEqual(['aviso']);
    regem.responder = {};
    agora -= 30 * MIN; // um pedido que ainda espera quando o dia vira
    await pedido(c);
    agora += 30 * MIN;
    await depoisDe(61);
    // o primeiro, que o Regem nunca recebeu, acabou no meio; o mais novo vai
    expect(regem.envios()).toEqual(['aviso', 'encerrar cancelado', 'aviso']);
    expect(regem.chegou[2]!.corpo.chave).not.toContain(novo);
    expect(await naTela(c)).toBe('ligados');
  });

  it('429: espera o que o Regem pediu, também para encerrar', async () => {
    const c = await conta();
    const id = await pedido(c);
    regem.responder.propostas = () => problema(429, 'limite-de-chamadas', { 'retry-after': '900' });
    await depoisDe(1);
    await decidir(id, 'aprovado');
    await depoisDe(14);
    expect(regem.envios()).toEqual(['aviso']);
    await depoisDe(1);
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido']);
  });

  it('o corpo recusado não vai de novo, e os outros seguem; o log só leva a frase do Regem', async () => {
    const c = await conta();
    const ruim = await pedido(c, { nome: 'Nome que não vai ao log' });
    agora += MIN;
    const bom = await pedido(c);
    regem.responder.propostas = (x) => (x.corpo.chave.endsWith(ruim) ? problema(422, 'regra-invalida') : undefined);
    await depoisDe(1);
    await depoisDe(61);
    expect(regem.chegou.map((x) => x.corpo.chave.split('/').pop())).toEqual([ruim, bom, bom]);
    expect(log.mock.calls.map((x) => x[0])).toEqual(['aviso ao Mister (campanha esperando aprovação): 422 regra-invalida: recusado: regra-invalida']);
  });

  it('o token recusado é trocado uma vez, com assinatura nova', async () => {
    const c = await conta();
    await pedido(c);
    regem.responder.propostas = (x) => (x.token === 'Bearer t1' ? problema(401, 'token-invalido') : undefined);
    await depoisDe(1);
    expect(regem.chegou.map((x) => x.token)).toEqual(['Bearer t1', 'Bearer t2']);
    expect(Object.values<any>((await estado(c)).abertas)[0].enviadaEm).toBe(new Date(agora).toISOString());
  });

  it('o DMS ID que ainda não dá a permissão: espera uma hora, sem bater no Regem', async () => {
    const c = await conta();
    await pedido(c);
    const rede = global.fetch;
    let pedidos = 0;
    global.fetch = (async () => {
      pedidos++;
      return new Response(JSON.stringify({ error: 'invalid_scope' }), { status: 400 });
    }) as typeof fetch;
    await depoisDe(1);
    await depoisDe(58);
    expect(pedidos).toBe(1);
    global.fetch = rede;
    await depoisDe(2);
    expect(regem.envios()).toEqual(['aviso']);
  });

  it('sem a permissão, ou pelo token do console, nada sai; a conexão continua valendo', async () => {
    const sem = await conta({ escopos: LEITURAS });
    const pelaChave = await conta({ origem: 'chave', credencial: cifrarToken('rgm_it_token_de_teste_0001', env.integracoes.chave) });
    for (const c of [sem, pelaChave]) await pedido(c);
    await depoisDe(1);
    await depoisDe(61);
    expect(regem.chegou).toEqual([]);
    expect(tokens).toEqual([]);
    expect(await estado(sem)).toBeUndefined();
    expect(await naTela(sem)).toBe('sem_permissao');
    expect(await naTela(pelaChave)).toBeUndefined();
  });

  it('a conta passou a outra empresa do Regem: o aviso da antiga é esquecido e a nova recebe o dela', async () => {
    const c = await conta();
    await pedido(c);
    await depoisDe(1);
    await poolSuper.query('update integracao_regem set empresa_id = $2, ligada_em = now() where conta_id = $1', [c, OUTRA_EMPRESA]);
    await depoisDe(1);
    expect(regem.chegou.map((x) => [x.rota, x.corpo.empresa])).toEqual([['propostas', EMPRESA], ['propostas', OUTRA_EMPRESA]]);
  });

  it('conectaram de novo no meio do envio: a volta velha não grava a parada por cima da conexão nova', async () => {
    const c = await conta();
    const id = await pedido(c);
    regem.responder.propostas = async () => {
      await conectarDeNovo(c);
      return problema(401, 'ligacao-invalida');
    };
    await depoisDe(1);
    expect(await naTela(c)).toBe('ligados');
    // o que talvez entrou continua anotado, e a vez se solta sozinha
    regem.responder = {};
    await decidir(id, 'recusado');
    await depoisDe(6);
    expect(regem.envios()).toEqual(['aviso', 'encerrar cancelado']);
  });

  it('desligar o Regem apaga o que estava guardado, e nada mais sai', async () => {
    const c = await conta();
    await pedido(c);
    await depoisDe(1);
    await poolSuper.query('delete from integracao_regem where conta_id = $1', [c]);
    expect(await estado(c)).toBeUndefined();
    await depoisDe(61);
    expect(regem.envios()).toEqual(['aviso']);
  });

  it('duas cópias da API ao mesmo tempo: um aviso só', async () => {
    const c = await conta();
    await pedido(c);
    agora += MIN;
    await Promise.all([avisos.volta(), copiaDaApi().volta()]);
    expect(regem.envios()).toEqual(['aviso']);

    // na repetição, a outra cópia roda inteira enquanto o Regem ainda não respondeu à primeira
    let cruzou = 0;
    regem.responder.propostas = async () => {
      if (++cruzou === 1) await copiaDaApi().volta();
      return undefined;
    };
    await depoisDe(60);
    expect(cruzou).toBe(1);
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
  });

  it('a falha de uma conta não para as outras, e uma conta não enxerga o guardado da outra', async () => {
    const [ruim, boa] = [await conta(), await conta()];
    for (const c of [ruim, boa]) await pedido(c);
    const comConta = ctx.comConta.bind(ctx);
    const falha = jest.spyOn(ctx, 'comConta').mockImplementation(async (id, fn) => {
      if (id === ruim) throw new Error('o banco caiu');
      return comConta(id, fn);
    });
    await depoisDe(1);
    falha.mockRestore();
    expect(regem.envios()).toEqual(['aviso']);
    const visto = (id: string) => ctx.comConta(id, async (db) => (await db.execute(sql`select conta_id from integracao_regem_mister`)).rows);
    expect(await visto(ruim)).toEqual([]);
    expect(await visto(boa)).toEqual([{ conta_id: boa }]);
  });

  it('com a chave do produto desligada: nada sai, nada é lido e a tela não diz nada', async () => {
    const c = await conta();
    await pedido(c);
    agora += MIN;
    delete process.env.AVISOS_AO_MISTER;
    const consultas = jest.spyOn(poolApp, 'connect');
    await avisos.agendada();
    await avisos.volta();
    expect(consultas).not.toHaveBeenCalled();
    consultas.mockRestore();
    expect(regem.chegou).toEqual([]);
    expect(await naTela(c)).toBeUndefined();
  });
});
