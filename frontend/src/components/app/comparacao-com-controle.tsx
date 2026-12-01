'use client';

import { formatarNumero } from '@/lib/formato';
import type { ComparacaoComControle as Comparacao } from '@/lib/tipos';

const pct = (x: number | null) => (x === null ? '—' : `${(x * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);

/**
 * Quem recebeu × o grupo de controle (plano de conversão, F5): a taxa de compra
 * dos dois na mesma janela, a diferença e quantos compraram A MAIS por causa da
 * campanha. A conta e o teste (95%) são do servidor; aqui, os números e o que
 * eles querem dizer.
 */
export function ComparacaoComControle({ c }: { c: Comparacao }) {
  const diferenca = c.diferencaPontos;
  return (
    <section aria-labelledby="titulo-controle" className="space-y-3 rounded-xl border border-borda p-3">
      <div className="space-y-1">
        <h3 id="titulo-controle" className="text-sm font-semibold text-tinta">
          Grupo de controle: quanto a campanha vendeu a mais
        </h3>
        <p className="text-xs leading-relaxed text-tinta-suave">
          {formatarNumero(c.pessoas)} {c.pessoas === 1 ? 'pessoa' : 'pessoas'} ({c.percentual}% do público) não {c.pessoas === 1 ? 'recebeu' : 'receberam'}.
          A diferença entre as duas taxas de compra, na mesma janela, é o que a campanha trouxe.
        </p>
      </div>

      {c.confianca === 'sem_entrega' ? (
        <p className="text-xs leading-relaxed text-tinta">A comparação começa quando a primeira mensagem for entregue.</p>
      ) : (
        <>
          <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-3">
            <div className="min-w-0 rounded-xl bg-superficie-2/60 p-3">
              <dt className="text-xs text-tinta-suave">Quem recebeu</dt>
              <dd className="numerico text-lg font-semibold text-tinta">{pct(c.taxaRecebeu)}</dd>
              <dd className="text-xs leading-snug text-tinta-suave">compraram</dd>
            </div>
            <div className="min-w-0 rounded-xl bg-superficie-2/60 p-3">
              <dt className="text-xs text-tinta-suave">Quem não recebeu</dt>
              <dd className="numerico text-lg font-semibold text-tinta">{pct(c.taxaControle)}</dd>
              <dd className="text-xs leading-snug text-tinta-suave">
                {formatarNumero(c.compradores)} de {formatarNumero(c.pessoas)} compraram
              </dd>
            </div>
            <div className="min-w-0 rounded-xl bg-acento-suave p-3">
              <dt className="text-xs text-tinta-suave">A mais pela campanha</dt>
              <dd className="numerico text-lg font-semibold text-tinta">
                {diferenca === null ? '—' : `${diferenca > 0 ? '+' : ''}${diferenca.toLocaleString('pt-BR')} pontos`}
              </dd>
              <dd className="text-xs leading-snug text-tinta-suave">
                ≈ {formatarNumero(c.compradoresAMais ?? 0)} {c.compradoresAMais === 1 ? 'pessoa comprou' : 'pessoas compraram'} por causa dela
              </dd>
            </div>
          </dl>
          <p className="text-xs leading-relaxed text-tinta">
            {c.confianca === 'clara'
              ? 'Com 95% de confiança, essa diferença não é acaso.'
              : 'A diferença ainda pode ser acaso: é pequena para o tamanho dos grupos. Mais compras na conta (uma janela maior, um público maior) ajudam a separar uma coisa da outra.'}
            {c.grupoPequeno ? ' O grupo de controle tem menos de 100 pessoas: leia com cuidado.' : ''}
          </p>
        </>
      )}
    </section>
  );
}
