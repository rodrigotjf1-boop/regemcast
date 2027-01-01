/**
 * OS AVISOS AO MISTER (Padrão DMS §15.6, porta `mister.propostas.enviar` do Regem): conta ao Regem que uma
 * campanha espera a aprovação de uma pessoa assim que o pedido nasce, repete de hora em hora enquanto espera
 * e encerra quando a pessoa decide ou o prazo acaba. As regras estão em `avisos-ao-mister.regras.ts`; aqui
 * ficam o banco e a rede.
 *
 * Só lê o pedido de aprovação: não aprova, não recusa e não muda nada nele. O e-mail e o aviso no celular que
 * o Regemcast já manda a quem aprova seguem iguais.
 *
 * O que já foi mandado fica em `integracao_regem_mister` (migration 056), e só esta rotina escreve nela. Cada
 * gravação confere a VEZ: com duas cópias da API no ar, uma só manda. Nenhuma transação fica aberta durante a
 * rede. Escopo de sistema só para achar as contas (motivo A de `docs/rls.md`); o resto roda dentro da conta.
 */
import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { eq, sql } from 'drizzle-orm';

import { env } from '../../config/env';
import { ContextoDb } from '../../db/contexto';
import { integracaoRegem, integracaoRegemMister } from '../../db/schema';
import { ErroDmsId, problemaDaProposta } from '../../dms/integracao-dms';
import { pedidosParaOMister, type PedidoParaOMister } from '../aprovacao/aprovacao.consulta';
import { decifrarToken } from '../meta/cripto';
import {
  PERMISSAO_DO_MISTER,
  assinarEnvio,
  avisosAoMisterLigados,
  guardadoDaConexao,
  lerEstadoDoMister,
  lerResposta,
  passosDaVolta,
  pedidoDaChave,
  propostaDaCampanha,
  type ConexaoDoMister,
  type Desfecho,
  type EstadoDoMister,
  type Passo,
} from './avisos-ao-mister.regras';
import { RegemCliente } from './regem.cliente';

/** A volta é curta porque o relógio recomeça a cada deploy; a hora do último envio de cada aviso está no banco. */
const INTERVALO_MS = 60_000;
/** A espera de cada chamada: o Regem parado nunca segura a rotina. */
const PRAZO_MS = 10_000;
/** Quantas contas por vez. */
const EM_PARALELO = 5;
/** O teto de envios de uma conta por volta; o resto vai na próxima. */
const PASSOS_POR_VOLTA = 20;
/** A cópia da API que caiu no meio devolve a vez sozinha. */
const VEZ_MS = 5 * 60_000;
/** O token recusado duas vezes, e o DMS ID que não dá a permissão. */
const ESPERA_DO_TOKEN_MS = 5 * 60_000;
const ESPERA_DO_DMS_ID_MS = 60 * 60_000;

type Porta = NonNullable<RegemCliente['portaDoMister']>;

/** O que esta volta sabe da conta: a conexão, o que está guardado e a vez dela. */
interface Volta {
  contaId: string;
  conexao: ConexaoDoMister | null;
  estado: EstadoDoMister;
  vez: string;
}

const motivoDe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

@Injectable()
export class AvisosAoMisterService {
  private readonly log = new Logger('AvisosAoMister');
  private rodando = false;

  /** Trocado nos testes. */
  agora: () => Date = () => new Date();

  constructor(
    private readonly ctx: ContextoDb,
    private readonly cliente: RegemCliente,
  ) {}

  @Interval(INTERVALO_MS)
  async agendada(): Promise<void> {
    if (!avisosAoMisterLigados()) return;
    // Nunca deixa subir: exceção aqui derruba o agendador.
    await this.volta().catch((e: unknown) => this.log.error(`a volta dos avisos ao Mister falhou: ${motivoDe(e)}`));
  }

  /** Uma volta por todas as contas. A falha de uma não para as outras. */
  async volta(): Promise<void> {
    if (!avisosAoMisterLigados() || this.rodando) return;
    const porta = this.cliente.portaDoMister;
    if (!porta) return;
    this.rodando = true;
    try {
      const contas = await this.contasComTrabalho();
      for (let i = 0; i < contas.length; i += EM_PARALELO) {
        await Promise.all(
          contas.slice(i, i + EM_PARALELO).map((c) => this.daConta(c, porta).catch((e: unknown) => this.log.warn(`avisos ao Mister de uma conta falharam nesta volta: ${motivoDe(e)}`))),
        );
      }
    } finally {
      this.rodando = false;
    }
  }

  /** Só quem deu a permissão pelo clique e tem campanha esperando, ou quem ainda tem um aviso aberto. */
  private async contasComTrabalho(): Promise<string[]> {
    return this.ctx.comEscopoSistema('regem.mister', async (db) => {
      const r = await db.execute(sql`
        select i.conta_id
          from integracao_regem i
          left join integracao_regem_mister m on m.conta_id = i.conta_id
         where (i.origem = 'clique' and i.credencial_cifrada is not null and i.escopos @> array[${PERMISSAO_DO_MISTER}]::text[]
                and exists (select 1 from acao_pedido a where a.conta_id = i.conta_id and a.situacao = 'aguardando'))
            or coalesce(m.estado -> 'abertas', '{}'::jsonb) <> '{}'::jsonb
         order by i.conta_id
      `);
      return (r.rows as { conta_id: string }[]).map((x) => x.conta_id);
    });
  }

  private async daConta(contaId: string, porta: Porta): Promise<void> {
    const { conexao, estado } = await this.ler(contaId);
    if (!passosDaVolta({ conexao, estado, pedidos: await this.pedidos(contaId, estado), agora: this.agora() }).length) return;

    // O que está guardado AGORA, com a vez na mão: a outra cópia da API pode ter mandado há pouco.
    const v = await this.pegarVez(contaId, conexao);
    if (!v) return;
    let feitos = 0;
    for (const passo of passosDaVolta({ conexao, estado: v.estado, pedidos: await this.pedidos(contaId, v.estado), agora: this.agora() })) {
      if (++feitos > PASSOS_POR_VOLTA) break;
      const r = await this.dar(passo, v, porta);
      if (r === 'perdi_a_vez') return;
      if (r === 'parar') break;
    }
    await this.gravar(v, { soltar: true });
  }

  // ───────────────────────────── o banco ─────────────────────────────

  private async ler(contaId: string): Promise<{ conexao: ConexaoDoMister | null; estado: EstadoDoMister }> {
    return this.ctx.comConta(contaId, async (db) => {
      const [conexao] = await db
        .select({
          origem: integracaoRegem.origem,
          credencialCifrada: integracaoRegem.credencialCifrada,
          empresaId: integracaoRegem.empresaId,
          escopos: integracaoRegem.escopos,
          ligadaEm: integracaoRegem.ligadaEm,
        })
        .from(integracaoRegem)
        .where(eq(integracaoRegem.contaId, contaId))
        .limit(1);
      const [m] = await db.select().from(integracaoRegemMister).where(eq(integracaoRegemMister.contaId, contaId)).limit(1);
      return { conexao: conexao ?? null, estado: lerEstadoDoMister(m?.estado) };
    });
  }

  private async pedidos(contaId: string, estado: EstadoDoMister): Promise<PedidoParaOMister[]> {
    return this.ctx.comConta(contaId, (db) => pedidosParaOMister(db, contaId, Object.keys(estado.abertas).map(pedidoDaChave).filter(Boolean)));
  }

  /** Reserva a conta para esta volta. `null` = outra cópia da API está com ela, ou a conexão foi desligada agora. */
  private async pegarVez(contaId: string, conexao: ConexaoDoMister | null): Promise<Volta | null> {
    const vez = randomUUID();
    const agora = this.agora();
    const daVez = JSON.stringify({ vez, vezAte: new Date(agora.getTime() + VEZ_MS).toISOString() });
    return this.ctx.comConta(contaId, async (db) => {
      const r = await db.execute(sql`
        insert into integracao_regem_mister as m (conta_id, estado)
        select conta_id, ${daVez}::jsonb from integracao_regem where conta_id = ${contaId}
        on conflict (conta_id) do update set estado = m.estado || excluded.estado, atualizado_em = now()
         where coalesce(m.estado ->> 'vezAte', '') collate "C" <= ${agora.toISOString()}
        returning estado
      `);
      const l = r.rows[0] as { estado: unknown } | undefined;
      return l ? { contaId, conexao, estado: lerEstadoDoMister(l.estado), vez } : null;
    });
  }

  /** Grava o que esta volta já sabe, se a vez ainda é dela. `false` = conectaram de novo ou desligaram o Regem no meio. */
  private async gravar(v: Volta, o?: { soltar: boolean }): Promise<boolean> {
    const vezAte = new Date(this.agora().getTime() + VEZ_MS).toISOString();
    const estado = JSON.stringify(o?.soltar ? v.estado : { ...v.estado, vez: v.vez, vezAte });
    return this.ctx.comConta(v.contaId, async (db) => {
      const r = await db.execute(sql`
        update integracao_regem_mister set estado = ${estado}::jsonb, atualizado_em = now()
         where conta_id = ${v.contaId} and estado ->> 'vez' = ${v.vez}
           and exists (select 1 from integracao_regem i where i.conta_id = ${v.contaId}
                          and date_trunc('milliseconds', i.ligada_em) is not distinct from ${v.conexao?.ligadaEm?.toISOString() ?? null}::timestamptz)
        returning conta_id
      `);
      return r.rows.length > 0;
    });
  }

  // ───────────────────────────── um passo ─────────────────────────────

  private async dar(passo: Passo, v: Volta, porta: Porta): Promise<'segue' | 'parar' | 'perdi_a_vez'> {
    const { abertas, lojas } = v.estado;
    const { chave } = passo;
    if (passo.faz === 'esquecer') {
      delete abertas[chave];
      return (await this.gravar(v)) ? 'segue' : 'perdi_a_vez';
    }

    let r: Desfecho;
    if (passo.faz === 'encerrar') {
      r = await this.enviar(v, porta, '/encerrar', () => ({ chave, motivo: passo.motivo }));
    } else {
      // Anota ANTES de mandar: se a resposta se perder, o aviso ainda é encerrado quando acabar.
      if (!abertas[chave]) {
        abertas[chave] = { loja: passo.loja, desde: passo.desde, enviadaEm: null };
        if (!(await this.gravar(v))) return 'perdi_a_vez';
      }
      r = await this.enviar(v, porta, '', (numero, agora) => {
        const proposta = propostaDaCampanha({ numero, chave, empresa: passo.loja, pedido: passo.pedido, agora });
        return problemaDaProposta(proposta) ?? proposta;
      });
    }

    const ligadaEm = v.conexao?.ligadaEm?.toISOString() ?? '';
    let segue: 'segue' | 'parar' = 'segue';
    if (r.tipo === 'ok') {
      if (v.conexao && guardadoDaConexao(v.conexao, v.estado)?.esperarAte) lojas[passo.loja] = { ligadaEm };
      if (passo.faz === 'encerrar') delete abertas[chave];
      else abertas[chave] = { loja: passo.loja, desde: passo.desde, enviadaEm: this.agora().toISOString() };
    } else {
      this.log.warn(`aviso ao Mister (${passo.faz === 'encerrar' ? 'encerrar' : 'campanha esperando aprovação'}): ${r.detalhe}`);
      if (r.tipo === 'nao_repetir') {
        const aberta = abertas[chave];
        if (passo.faz === 'encerrar') delete abertas[chave];
        else if (aberta) aberta.recusada = true;
      } else {
        segue = 'parar';
      }
      if (r.tipo === 'parar') {
        lojas[passo.loja] = { ligadaEm, parado: { motivo: r.motivo, em: this.agora().toISOString() } };
        for (const [k, a] of Object.entries(abertas)) if (a.loja === passo.loja) delete abertas[k];
      }
      if (r.tipo === 'esperar') lojas[passo.loja] = { ligadaEm, esperarAte: r.ate };
    }
    return (await this.gravar(v)) ? segue : 'perdi_a_vez';
  }

  // ───────────────────────────── a rede ─────────────────────────────

  /**
   * Manda um corpo, assinado sobre o texto que vai, com o número também no `webhook-id`. O corpo que vem como
   * frase é o problema que ele tem: nada sai, e o mesmo não se tenta de novo. O token do DMS ID recusado é
   * trocado uma vez, com assinatura nova.
   */
  private async enviar(v: Volta, porta: Porta, caminho: '' | '/encerrar', montar: (numero: string, agora: Date) => object | string): Promise<Desfecho> {
    const numero = `cast-${randomUUID()}`;
    const corpo = montar(numero, this.agora());
    if (typeof corpo === 'string') return { tipo: 'nao_repetir', detalhe: corpo };
    const texto = JSON.stringify(corpo);

    let ligacao: string;
    try {
      ligacao = decifrarToken(v.conexao?.credencialCifrada ?? '', env.integracoes.chave);
    } catch {
      return { tipo: 'parar', motivo: 'ligacao-invalida', detalhe: 'a ligação da conta não abre com a chave atual' };
    }
    const daqui = (ms: number) => new Date(this.agora().getTime() + ms).toISOString();
    for (let tentativa = 1; ; tentativa++) {
      let token: string;
      try {
        token = await porta.token();
      } catch (e) {
        const recusou = e instanceof ErroDmsId && e.status >= 400 && e.status < 500;
        return recusou ? { tipo: 'esperar', ate: daqui(ESPERA_DO_DMS_ID_MS), detalhe: motivoDe(e) } : { tipo: 'sem_resposta', detalhe: motivoDe(e) };
      }
      let r: Desfecho;
      try {
        const res = await fetch(`${porta.recurso}/mister/propostas${caminho}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'DMS-Ligacao': ligacao,
            accept: 'application/json',
            'content-type': 'application/json',
            ...assinarEnvio(ligacao, numero, texto, this.agora()),
          },
          body: texto,
          redirect: 'manual',
          signal: AbortSignal.timeout(PRAZO_MS),
        });
        r = lerResposta({ status: res.status, corpo: await res.json().catch((): null => null), retryAfter: res.headers.get('retry-after') }, this.agora());
      } catch {
        return { tipo: 'sem_resposta', detalhe: 'o Regem não respondeu' };
      }
      if (r.tipo !== 'token') return r;
      porta.esquecer();
      if (tentativa === 2) return { tipo: 'esperar', ate: daqui(ESPERA_DO_TOKEN_MS), detalhe: r.detalhe };
    }
  }
}
