/**
 * O cliente novo do Cardápio Web na leitura das 4h (ERR-062), contra o Postgres
 * de verdade como `regemcast_app` (RLS valendo): quem a loja ganhou depois da
 * importação entra pelas regras da importação; a mesma pessoa com o celular na
 * outra forma não ganha linha nova; quem pediu para sair ou para apagar os dados
 * não volta; sem a declaração do dono, ninguém entra. O Cardápio Web é falso
 * (as páginas da lista de clientes), o resto é o serviço de verdade.
 *
 * Precisa de um banco DESCARTÁVEL com as migrations; sem as duas variáveis,
 * pula (o CI não tem banco): REGEMCAST_TESTE_PG_URL (como regemcast_app) e
 * REGEMCAST_TESTE_PG_SUPER (o dono do banco, só para montar e conferir).
 * Telefones visivelmente fictícios (V34).
 */
const CHAVE = Buffer.alloc(32, 9).toString('base64');
jest.mock('../../config/env', () => ({ env: { integracoes: { chave: Buffer.alloc(32, 9).toString('base64') } } }));

import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { cifrarToken } from '../meta/cripto';
import type { CardapiowebCliente } from './cardapioweb.cliente';
import type { ClienteCardapioWeb } from './cardapioweb.regras';
import { SaldosCardapiowebService } from './cardapioweb.saldos.service';
import { CardapiowebService } from './cardapioweb.service';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

/** Celulares fictícios: com o 9 (`…9`) e a outra forma, sem ele. */
const TEL = {
  novo: '5521960000101',
  novoSem9: '552160000101',
  jaComSem9: '552160000102', // na base SEM o 9; o Cardápio Web manda COM
  jaComCom9: '5521960000102',
  saiu: '5521960000103',
  apagou: '5521960000104',
  desligou: '5521960000105',
  outroNovo: '5521960000106',
  saiuSem9: '552160000107', // pediu para sair com o número SEM o 9; o Cardápio Web manda COM
  saiuCom9: '5521960000107',
} as const;

const cliente = (id: number, tel: string, extra: Partial<ClienteCardapioWeb> = {}): ClienteCardapioWeb => ({
  id,
  name: `Cliente ${id}`,
  phone_number: tel.slice(2),
  ddi: '55',
  created_at: '2026-11-20T15:00:00Z',
  notifications_enabled: true,
  ...extra,
});

descrever('cliente novo na leitura das 4h contra o Postgres (ERR-062)', () => {
  let poolApp: Pool;
  let poolSuper: Pool;
  let ctx: ContextoDb;
  let paginas: ClienteCardapioWeb[][];
  let leitura: SaldosCardapiowebService;
  let tela: CardapiowebService;

  const falso = {
    clientes: jest.fn(async (_c: unknown, pagina: number) => ({
      customers: paginas[pagina - 1] ?? [],
      pagination: { current_page: pagina, total_pages: paginas.length, total_customers: paginas.flat().length },
    })),
  } as unknown as CardapiowebCliente;

  /** Uma conta com a importação concluída há uma hora; `declarou` = o dono fez a declaração. */
  async function lojaImportada(declarou = true) {
    const contaId = randomUUID();
    await poolSuper.query('insert into conta (id, nome, status) values ($1, $2, $3)', [contaId, 'Lanches Exemplo', 'ativa']);
    const dono = randomUUID();
    await poolSuper.query(
      `insert into usuario (id, conta_id, nome, email, senha_hash, papel, status) values ($1, $2, 'Paula', $3, 'x', 'dono', 'ativo')`,
      [dono, contaId, `dono-${dono.slice(0, 8)}@exemplo.test`],
    );
    const importacaoId = randomUUID();
    await poolSuper.query(`insert into importacao (id, conta_id, formato) values ($1, $2, 'cardapioweb')`, [importacaoId, contaId]);
    const listaId = randomUUID();
    await poolSuper.query(`insert into contato_lista (id, conta_id, nome) values ($1, $2, 'Clientes Cardápio Web')`, [listaId, contaId]);
    const umaHora = new Date(Date.now() - 3_600_000);
    await poolSuper.query(
      `insert into integracao_cardapioweb (conta_id, credencial_cifrada, loja_nome, sinc_status, sinc_concluida_em, lista_id, importacao_id, consentimento_por, consentimento_em)
       values ($1, $2, 'Lanches Exemplo', 'concluida', $3, $4, $5, $6, $7)`,
      [contaId, cifrarToken('chave-de-teste', CHAVE), umaHora, listaId, importacaoId, declarou ? dono : null, declarou ? umaHora : null],
    );
    return { contaId, importacaoId, listaId };
  }

  const contato = async (contaId: string, tel: string) =>
    (
      await poolSuper.query(
        'select telefone_e164, nome, opt_out, consentimento_origem, consentimento_evidencia, importacao_id, data_nascimento from contato where conta_id = $1 and telefone_e164 = $2',
        [contaId, tel],
      )
    ).rows[0];
  const quantos = async (contaId: string) =>
    Number((await poolSuper.query('select count(*)::int as n from contato where conta_id = $1', [contaId])).rows[0].n);

  beforeAll(() => {
    poolApp = new Pool({ connectionString: URL_APP, max: 4 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 3 });
    ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);
    const auditoria = new AuditoriaService(ctx);
    leitura = new SaldosCardapiowebService(ctx, falso, auditoria);
    tela = new CardapiowebService(ctx, falso, auditoria);
  });
  afterAll(async () => {
    await poolApp.end();
    await poolSuper.end();
  });

  it('quem a loja ganhou depois da importação entra; quem já estava, em qualquer forma do celular, não ganha outra linha', async () => {
    const { contaId, importacaoId, listaId } = await lojaImportada();
    // Na base: a mesma pessoa SEM o 9, um que pediu para sair e um que pediu para apagar os dados.
    await poolSuper.query(
      `insert into contato (conta_id, telefone_e164, nome, consentimento_origem, consentimento_em) values ($1, $2, 'Já estava', 'declarado', now())`,
      [contaId, TEL.jaComSem9],
    );
    await poolSuper.query(
      `insert into contato (conta_id, telefone_e164, opt_out, opt_out_em, opt_out_origem) values ($1, $2, true, now(), 'manual'), ($1, $3, true, now(), 'pedido_exclusao')`,
      [contaId, TEL.saiu, TEL.apagou],
    );
    paginas = [
      [cliente(1, TEL.novo, { birth_date: '1990-05-17', email: 'Novo@Exemplo.test' }), cliente(2, TEL.jaComCom9), cliente(3, TEL.saiu)],
      [cliente(4, TEL.apagou), cliente(5, TEL.desligou, { notifications_enabled: false }), cliente(6, TEL.outroNovo, { phone_number: '0800 123 4567' })],
    ];

    await leitura.passo(contaId);

    const novo = await contato(contaId, TEL.novo);
    expect(novo).toMatchObject({ nome: 'Cliente 1', opt_out: false, consentimento_origem: 'api', importacao_id: importacaoId });
    expect(novo.consentimento_evidencia).toContain('Entrou pela leitura diária da lista de clientes');
    expect(novo.consentimento_evidencia).toContain('desde 20/11/2026');
    expect(novo.consentimento_evidencia).toContain('declaração de consentimento do dono');
    expect(String(novo.data_nascimento)).toContain('1990');
    // A mesma pessoa na outra forma do celular: nenhuma linha nova; quem saiu e quem apagou continuam bloqueados.
    expect(await contato(contaId, TEL.jaComCom9)).toBeUndefined();
    expect(await contato(contaId, TEL.novoSem9)).toBeUndefined();
    expect((await contato(contaId, TEL.saiu)).opt_out).toBe(true);
    expect((await contato(contaId, TEL.apagou)).opt_out).toBe(true);
    // Desligou o WhatsApp no Cardápio Web: entra descadastrado. O 0800 do marketplace fica de fora.
    expect((await contato(contaId, TEL.desligou)).opt_out).toBe(true);
    expect(await quantos(contaId)).toBe(5);
    // Na lista: o novo e quem já estava (na forma da base); nunca quem não pode receber.
    const naLista = (
      await poolSuper.query(
        'select c.telefone_e164 from contato_lista_item i join contato c on c.id = i.contato_id where i.lista_id = $1 order by 1',
        [listaId],
      )
    ).rows.map((r) => r.telefone_e164);
    expect(naLista).toEqual([TEL.jaComSem9, TEL.novo].sort());
    const auditoria = await poolSuper.query(
      `select detalhe from auditoria where conta_id = $1 and acao = 'cardapioweb.clientes_novos'`,
      [contaId],
    );
    expect(auditoria.rows.map((r) => r.detalhe.novos)).toEqual([1]);

    // O cartão conta quem entrou depois da importação e pode receber.
    const situacao = await tela.situacao(contaId);
    expect(situacao.sincronizacao.novosDepois).toBe(1);

    // A leitura do dia seguinte não repete nada.
    await poolSuper.query('update integracao_cardapioweb set saldos_pagina = 0 where conta_id = $1', [contaId]);
    await leitura.passo(contaId);
    expect(await quantos(contaId)).toBe(5);
  });

  it('sem a declaração do dono, ninguém entra pela leitura (só o descadastro)', async () => {
    const { contaId } = await lojaImportada(false);
    paginas = [[cliente(1, TEL.novo), cliente(2, TEL.desligou, { notifications_enabled: false })]];
    await leitura.passo(contaId);
    expect(await contato(contaId, TEL.novo)).toBeUndefined();
    expect((await contato(contaId, TEL.desligou)).opt_out).toBe(true);
  });

  it('quem pediu para sair com o número SEM o 9 não volta liberado quando o Cardápio Web manda COM o 9', async () => {
    const { contaId } = await lojaImportada();
    await poolSuper.query(
      `insert into contato (conta_id, telefone_e164, opt_out, opt_out_em, opt_out_origem) values ($1, $2, true, now(), 'manual')`,
      [contaId, TEL.saiuSem9],
    );
    paginas = [[cliente(1, TEL.saiuCom9)]];
    await leitura.passo(contaId);
    expect(await contato(contaId, TEL.saiuCom9)).toBeUndefined();
    expect(await quantos(contaId)).toBe(1);
  });

  it('o mesmo número em dois cadastros, um com o WhatsApp desligado: vale a saída, e ele nem passa pela lista', async () => {
    const { contaId, listaId } = await lojaImportada();
    paginas = [[cliente(1, TEL.novo), cliente(2, TEL.novo, { notifications_enabled: false })]];
    await leitura.passo(contaId);
    const c = await contato(contaId, TEL.novo);
    expect(c.opt_out).toBe(true);
    expect(c.consentimento_evidencia).toBeNull();
    const naLista = await poolSuper.query('select count(*)::int as n from contato_lista_item where lista_id = $1', [listaId]);
    expect(naLista.rows[0].n).toBe(0);
  });
});
