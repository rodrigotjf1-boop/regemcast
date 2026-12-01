'use client';

import { formatarNumero } from '@/lib/formato';

/** Espelho de `CONTROLE_PERCENTUAL` e `PUBLICO_MINIMO_DO_CONTROLE` (`campanha/controle.regras.ts`); quem decide é o servidor. */
const PERCENTUAL = 10;
const MINIMO = 200;

/**
 * A opção do grupo de controle no "Montar campanha" (plano de conversão, F5):
 * 10% do público, sorteados ao montar, NÃO recebem — para comparar com quem
 * recebeu e ver quanto a campanha vende a mais. Nasce desligada. A conta da
 * divisão aqui é só a estimativa; o sorteio e o mínimo são do servidor.
 */
export function GrupoDeControle({
  ligado,
  aoMudar,
  publico,
}: {
  ligado: boolean;
  aoMudar: (ligado: boolean) => void;
  /** Quantos do público podem receber (a prévia); nulo enquanto conta. */
  publico: number | null;
}) {
  const ficam = publico !== null ? Math.round((publico * PERCENTUAL) / 100) : null;
  const pequeno = publico !== null && publico < MINIMO;

  return (
    <div className="space-y-2 rounded-lg border border-borda p-3 text-xs leading-relaxed text-tinta">
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={ligado} onChange={(e) => aoMudar(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          <strong className="font-medium">Guardar {PERCENTUAL}% do público como grupo de controle.</strong> Essas pessoas, sorteadas ao montar,
          NÃO recebem: comparando com quem recebeu, você vê quanto a campanha vendeu a mais — e não só quem comprou depois dela.
        </span>
      </label>
      {ligado && ficam !== null && publico !== null ? (
        pequeno ? (
          <p className="text-atencao">
            Este público tem {formatarNumero(publico)} {publico === 1 ? 'pessoa' : 'pessoas'}: o grupo de controle precisa de pelo menos{' '}
            {formatarNumero(MINIMO)} — com menos, a diferença seria acaso. Escolha um público maior ou desligue esta opção.
          </p>
        ) : (
          <p className="text-tinta-suave">
            Cerca de <span className="numerico text-tinta">{formatarNumero(ficam)}</span> ficam no grupo de controle e{' '}
            <span className="numerico text-tinta">{formatarNumero(publico - ficam)}</span> recebem. O número exato sai do sorteio, ao montar.
          </p>
        )
      ) : null}
    </div>
  );
}
