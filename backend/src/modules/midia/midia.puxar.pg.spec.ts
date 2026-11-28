/**
 * O arquivo puxado da Meta contra o Postgres de verdade, como `regemcast_app`
 * (RLS valendo): o mesmo conteúdo entra UMA vez por conta, duas campanhas
 * montadas ao mesmo tempo não duplicam, e uma conta não enxerga o arquivo da
 * outra — e a lista da tela casa cada modelo da Meta com o nosso.
 *
 * Precisa de um banco DESCARTÁVEL com as migrations; sem as duas variáveis,
 * pula (o CI não tem banco): REGEMCAST_TESTE_PG_URL (como regemcast_app) e
 * REGEMCAST_TESTE_PG_SUPER (o dono do banco, só para montar e conferir).
 */
jest.mock('../../config/env', () => ({ env: { meta: {} } }));
jest.mock('../../common/baixar-publico', () => ({
  ...jest.requireActual('../../common/baixar-publico'),
  baixarPublico: jest.fn(),
}));

import { drizzle } from 'drizzle-orm/node-postgres';
import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { baixarPublico } from '../../common/baixar-publico';
import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { MetaService } from '../meta/meta.service';
import { MidiaService } from './midia.service';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

const ENDERECO = 'https://scontent.whatsapp.net/v/t61.0-34/exemplo.jpg';
/** Um "JPEG" do tamanho pedido, com o miolo diferente por `marca`. */
function jpeg(marca: number, tamanho = 2048): Buffer {
  const b = Buffer.alloc(tamanho, marca);
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]).copy(b);
  return b;
}
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

descrever('arquivo puxado da Meta contra o Postgres', () => {
  let poolApp: Pool;
  let poolSuper: Pool;
  let ctx: ContextoDb;
  let midias: MidiaService;

  async function novaConta(): Promise<string> {
    const id = randomUUID();
    await poolSuper.query('insert into conta (id, nome, status) values ($1, $2, $3)', [id, 'Lanches Exemplo', 'ativa']);
    return id;
  }
  const guardadas = async (conta: string) =>
    (await poolSuper.query('select id, nome_arquivo, tipo_mime, tamanho_bytes, criado_por from midia where conta_id = $1 order by criado_em', [conta])).rows;
  const meta = (conteudo: Buffer) => (baixarPublico as jest.Mock).mockResolvedValueOnce({ conteudo, tipoMime: 'image/jpeg' });

  beforeAll(() => {
    poolApp = new Pool({ connectionString: URL_APP, max: 6 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 3 });
    ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);
    midias = new MidiaService(ctx, {} as never, new AuditoriaService(ctx));
  });
  afterAll(async () => {
    await poolApp.end();
    await poolSuper.end();
  });

  it('guarda uma vez; a segunda campanha acha o mesmo arquivo; arquivo novo entra', async () => {
    const conta = await novaConta();
    meta(jpeg(1));
    const primeira = await midias.puxarDaMeta(conta, ENDERECO, 'image', 'black_friday1');
    meta(jpeg(1));
    expect(await midias.puxarDaMeta(conta, ENDERECO, 'image', 'black_friday1')).toBe(primeira);
    // Mesmo tamanho, conteúdo diferente: a imagem do modelo mudou na Meta.
    meta(jpeg(2));
    expect(await midias.puxarDaMeta(conta, ENDERECO, 'image', 'black_friday1')).not.toBe(primeira);

    const linhas = await guardadas(conta);
    expect(linhas).toHaveLength(2);
    expect(linhas[0]).toMatchObject({ nome_arquivo: 'black_friday1.jpg', tipo_mime: 'image/jpeg', tamanho_bytes: 2048, criado_por: null });
    // Pronto para o disparo e para a prévia, com os bytes certos.
    expect(await midias.disponivelParaEnvio(conta, primeira!)).toBe(true);
    expect((await midias.ler(conta, primeira!.slice(6))).conteudo.equals(jpeg(1))).toBe(true);
    const r = await poolSuper.query(`select count(*)::int as n from auditoria where conta_id = $1 and acao = 'midia.puxada_da_meta'`, [conta]);
    expect(r.rows[0].n).toBe(2);
  });

  it('o arquivo que a própria pessoa já subiu também serve: não duplica', async () => {
    const conta = await novaConta();
    const id = randomUUID();
    await poolSuper.query(
      `insert into midia (id, conta_id, nome_arquivo, tipo_mime, tamanho_bytes, conteudo) values ($1, $2, 'foto.jpg', 'image/jpeg', 2048, $3)`,
      [id, conta, jpeg(3)],
    );
    meta(jpeg(3));
    expect(await midias.puxarDaMeta(conta, ENDERECO, 'image', 'x')).toBe(`midia:${id}`);
  });

  it('arquivo igual que já perdeu os bytes não conta: entra de novo', async () => {
    const conta = await novaConta();
    await poolSuper.query(
      `insert into midia (conta_id, nome_arquivo, tipo_mime, tamanho_bytes, conteudo) values ($1, 'foto.jpg', 'image/jpeg', 2048, null)`,
      [conta],
    );
    meta(jpeg(4));
    const nova = await midias.puxarDaMeta(conta, ENDERECO, 'image', 'x');
    expect(await midias.disponivelParaEnvio(conta, nova!)).toBe(true);
  });

  it('duas contas com o mesmo arquivo: cada uma com o seu, e uma não lê o da outra', async () => {
    const [a, b] = [await novaConta(), await novaConta()];
    meta(jpeg(5));
    const daA = await midias.puxarDaMeta(a, ENDERECO, 'image', 'x');
    meta(jpeg(5));
    const daB = await midias.puxarDaMeta(b, ENDERECO, 'image', 'x');
    expect(daB).not.toBe(daA);
    await expect(midias.ler(b, daA!.slice(6))).rejects.toThrow('não encontrado');
  });

  it('duas campanhas ao mesmo tempo: a segunda espera a primeira e usa o arquivo dela', async () => {
    const conta = await novaConta();
    const conteudo = jpeg(6);
    const impressao = createHash('sha256').update(conteudo).digest('hex');
    // Outra conexão segura a trava, como a primeira campanha no meio da gravação.
    const primeira = await poolSuper.connect();
    const id = randomUUID();
    try {
      await primeira.query('begin');
      const pid = (await primeira.query('select pg_backend_pid() as pid')).rows[0].pid as number;
      await primeira.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`midia-da-meta:${conta}:${impressao}`]);
      await primeira.query(
        `insert into midia (id, conta_id, nome_arquivo, tipo_mime, tamanho_bytes, conteudo) values ($1, $2, 'x.jpg', 'image/jpeg', 2048, $3)`,
        [id, conta, conteudo],
      );

      meta(conteudo);
      const segunda = midias.puxarDaMeta(conta, ENDERECO, 'image', 'x');
      // Só confirma a primeira quando a segunda está PARADA atrás dela (V45).
      let parada = false;
      for (let i = 0; i < 100 && !parada; i++) {
        await esperar(50);
        const r = await poolSuper.query('select count(*)::int as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid]);
        parada = r.rows[0].n > 0;
      }
      expect(parada).toBe(true);
      await primeira.query('commit');

      expect(await segunda).toBe(`midia:${id}`);
    } finally {
      await primeira.query('rollback').catch(() => undefined);
      primeira.release();
    }
    expect(await guardadas(conta)).toHaveLength(1);
  });

  it('a lista da tela: o modelo daqui traz o arquivo e o cupom; o que já existia na Meta vem como tal', async () => {
    const [conta, outra] = [await novaConta(), await novaConta()];
    const modelo = (c: string, nome: string, metaId: string | null, midia: string | null, botoes: unknown[] = []) =>
      poolSuper.query(
        `insert into modelo (conta_id, nome, idioma, corpo, cabecalho_midia, botoes, meta_template_id) values ($1, $2, 'pt_BR', 'Oi', $3, $4, $5)`,
        [c, nome, midia, JSON.stringify(botoes), metaId],
      );
    // O id da Meta é único no banco inteiro (`idx_modelo_meta_id`): um por execução, para a spec rodar de novo no mesmo banco.
    const rodada = `9000${Date.now()}`;
    const idDaMeta = (n: number) => `${rodada}${n}`;
    await modelo(conta, 'pelo_id', idDaMeta(1), 'midia:aaa', [{ tipo: 'COPY_CODE', texto: ' VOLTA10 ' }]);
    await modelo(conta, 'pelo_nome', null, null);
    // O de OUTRA conta com o mesmo nome do que veio da Meta: não pode contar.
    await modelo(outra, 'black_friday1', null, 'midia:da-outra');

    const servico = new MetaService(ctx, {} as never, {} as never, {} as never);
    jest.spyOn(servico, 'modelos').mockResolvedValue(
      [
        { id: idDaMeta(1), nome: 'pelo_id', idioma: 'pt_BR' },
        { id: idDaMeta(2), nome: 'pelo_nome', idioma: 'pt_BR' },
        { id: idDaMeta(3), nome: 'pelo_nome', idioma: 'en_US' },
        { id: idDaMeta(4), nome: 'black_friday1', idioma: 'pt_BR' },
      ] as never,
    );

    const lista = await ctx.comConta(conta, () => servico.modelosParaTela(conta));
    expect(lista.map((m) => m.noRegemcast)).toEqual([
      { cabecalhoMidia: 'midia:aaa', cupom: 'VOLTA10' },
      { cabecalhoMidia: null, cupom: null },
      null,
      null,
    ]);
  });
});
