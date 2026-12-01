/**
 * O grupo de controle da campanha (plano de conversão, F5) — as regras puras.
 *
 * Uma parte do público (10%) NÃO recebe a campanha. Comparando quem recebeu
 * com quem não recebeu, na mesma janela, sai quanto a campanha vende A MAIS —
 * o que "Compraram" sozinho não diz (quem compra toda semana compraria de
 * qualquer jeito).
 *
 * - **O sorteio** é do contato NESTA campanha, pelo `hashtext` de
 *   `campanha:contato`: fixo (montar de novo dá o mesmo), sem depender da ordem
 *   das linhas, e feito no banco, de uma vez.
 * - **Tamanho mínimo:** com menos de 200 pessoas no público, o grupo teria
 *   menos de 20 e a diferença seria acaso — a montagem recusa (regra nossa).
 * - **A comparação** é a diferença das duas taxas de compra, com o teste das
 *   duas proporções (z, 95%): fora dele, a tela diz que a diferença ainda pode
 *   ser acaso. Regra fixa, sem IA.
 */
import { BadRequestException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

/** A parte do público que vai para o grupo de controle. */
export const CONTROLE_PERCENTUAL = 10;
/** O público mínimo (recebem + controle) para ter grupo de controle. */
export const PUBLICO_MINIMO_DO_CONTROLE = 200;
/** Abaixo disto, o grupo é pequeno: a tela avisa mesmo com a diferença "clara". */
export const CONTROLE_PEQUENO = 100;
/** O z de 95% nas duas pontas. */
const Z_95 = 1.96;

/**
 * Verdadeiro para quem cai no grupo de controle: o resto (0 a 99) do hash de
 * `campanha:contato` abaixo do percentual. `% 100 + 100) % 100` porque o
 * `hashtext` pode ser negativo (e `abs` estoura no menor inteiro).
 */
export function sorteioDoControle(campanhaId: string, contatoId: SQL, percentual: number): SQL {
  return sql`(((hashtext(${campanhaId}::text || ':' || ${contatoId}::text)::bigint % 100) + 100) % 100 < ${percentual}::int)`;
}

/** Recusa a montagem com o grupo de controle quando o público é pequeno demais para comparar. */
export function exigirTamanhoDoControle(recebem: number, controle: number): void {
  const publico = recebem + controle;
  if (publico < PUBLICO_MINIMO_DO_CONTROLE) {
    throw new BadRequestException(
      `O grupo de controle precisa de pelo menos ${PUBLICO_MINIMO_DO_CONTROLE} pessoas no público (este tem ${publico.toLocaleString('pt-BR')}): com menos, a diferença entre quem recebeu e quem não recebeu seria acaso. Desligue o grupo de controle ou escolha um público maior.`,
    );
  }
}

/** O que a consulta soma do grupo de controle na janela. */
export interface VendasDoControle {
  pessoas: number;
  compradores: number;
  pedidos: number;
  faturamentoCentavos: number;
}

export type ConfiancaDaDiferenca = 'clara' | 'pode_ser_acaso' | 'sem_entrega';

export interface ComparacaoComControle extends VendasDoControle {
  percentual: number;
  /** Compradores ÷ pessoas do grupo de controle (0 a 1). */
  taxaControle: number | null;
  /** Compradores ÷ entregues de quem recebeu (0 a 1) — a mesma conta de "Compraram". */
  taxaRecebeu: number | null;
  /** taxaRecebeu − taxaControle, em pontos percentuais (12,5 = 12,5 pontos). */
  diferencaPontos: number | null;
  /** Quantos compradores a campanha trouxe A MAIS: a diferença das taxas × quem recebeu. Nunca negativo. */
  compradoresAMais: number | null;
  confianca: ConfiancaDaDiferenca;
  /** O grupo tem menos de 100 pessoas: mesmo "clara", a tela avisa. */
  grupoPequeno: boolean;
}

/**
 * Compara quem recebeu (entregues e compradores de "Compraram") com o grupo de
 * controle, pelo teste das duas proporções com variância conjunta.
 */
export function compararComControle(
  percentual: number,
  recebeu: { entregues: number; compradores: number },
  controle: VendasDoControle,
): ComparacaoComControle {
  const base = { ...controle, percentual, grupoPequeno: controle.pessoas < CONTROLE_PEQUENO };
  if (recebeu.entregues <= 0 || controle.pessoas <= 0) {
    return {
      ...base,
      taxaControle: controle.pessoas > 0 ? controle.compradores / controle.pessoas : null,
      taxaRecebeu: null,
      diferencaPontos: null,
      compradoresAMais: null,
      confianca: 'sem_entrega',
    };
  }
  const p1 = recebeu.compradores / recebeu.entregues;
  const p2 = controle.compradores / controle.pessoas;
  const juntos = (recebeu.compradores + controle.compradores) / (recebeu.entregues + controle.pessoas);
  const erro = Math.sqrt(juntos * (1 - juntos) * (1 / recebeu.entregues + 1 / controle.pessoas));
  const z = erro > 0 ? (p1 - p2) / erro : 0;
  return {
    ...base,
    taxaControle: p2,
    taxaRecebeu: p1,
    diferencaPontos: Math.round((p1 - p2) * 1000) / 10,
    compradoresAMais: Math.max(0, Math.round((p1 - p2) * recebeu.entregues)),
    confianca: Math.abs(z) >= Z_95 ? 'clara' : 'pode_ser_acaso',
  };
}
