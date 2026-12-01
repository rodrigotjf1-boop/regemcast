/**
 * Cupom e origem do link — o que prova que o pedido veio de uma campanha
 * (plano de conversão, F4). Uma regra só para os dois lados: o pedido do
 * Cardápio Web (`compra.cupons`, `compra.origem`) e a campanha
 * (`campanha.rastreio_cupom`, `campanha.rastreio_origem`).
 *
 * A comparação é por igualdade no banco, com o texto JÁ normalizado aqui: o
 * `upper()`/`lower()` do Postgres segue o `lc_ctype` e, em "C", não troca letra
 * acentuada (V52). Por isso o código normaliza e o SQL só compara.
 */
import { sql, type SQL } from 'drizzle-orm';

export const TAMANHO_MAXIMO_DO_CUPOM = 40;
export const TAMANHO_MAXIMO_DA_ORIGEM = 80;
export const CUPONS_POR_PEDIDO = 10;

/**
 * O código do cupom como se compara: sem espaço nenhum (o cliente digita "sexta 10"
 * ou "SEXTA10"), em NFC e em maiúsculas. Vazio vira nulo.
 */
export function normalizarCupom(bruto: unknown): string | null {
  if (typeof bruto !== 'string') return null;
  const t = bruto.normalize('NFC').replace(/\s+/g, '').toLocaleUpperCase('pt-BR');
  return t ? t.slice(0, TAMANHO_MAXIMO_DO_CUPOM) : null;
}

/** A origem do link como veio (é o que a tela mostra): aparada, espaços simples, até 80. Vazia vira nula. */
export function normalizarOrigem(bruto: unknown): string | null {
  if (typeof bruto !== 'string') return null;
  const t = bruto.normalize('NFC').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, TAMANHO_MAXIMO_DA_ORIGEM) : null;
}

/** A chave para achar a mesma origem sem ligar para maiúsculas ("Insta" = "insta"). Só no código. */
export function chaveDaOrigem(origem: string): string {
  return origem.normalize('NFC').toLocaleLowerCase('pt-BR');
}

/**
 * Os cupons de um pedido do Cardápio Web: `discounts[]` com `category = coupon`
 * e código (o cupom aplicado sozinho não tem código — doc "Consultar detalhes do
 * pedido", conferida em 01/12/2026). Sem repetir, até 10.
 */
export function cuponsDoPedido(descontos: unknown): string[] {
  if (!Array.isArray(descontos)) return [];
  const vistos = new Set<string>();
  for (const d of descontos) {
    if (!d || typeof d !== 'object') continue;
    const desconto = d as { category?: unknown; coupon_code?: unknown };
    if (desconto.category !== 'coupon') continue;
    const codigo = normalizarCupom(desconto.coupon_code);
    if (codigo) vistos.add(codigo);
    if (vistos.size >= CUPONS_POR_PEDIDO) break;
  }
  return [...vistos];
}

/** Uma lista de texto como `text[]`, um parâmetro por item (nunca texto montado à mão). Nulo continua nulo. */
export function listaDeTextoSql(lista: readonly string[] | null | undefined): SQL {
  if (lista === null || lista === undefined) return sql`null::text[]`;
  if (!lista.length) return sql`'{}'::text[]`;
  return sql`array[${sql.join(
    lista.map((v) => sql`${v}::text`),
    sql`, `,
  )}]::text[]`;
}
