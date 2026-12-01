'use client';

import { useEffect, useState } from 'react';

import type { CampanhaDaRegra } from '@/components/app/regras/use-catalogo-das-regras';
import { Input, Select } from '@/components/ui/input';
import { formatarData } from '@/lib/formato';
import {
  PERIODO_MAXIMO_DA_CONVERSAO,
  PERIODO_PADRAO_DA_CONVERSAO,
  comPeriodo,
  escolherCampanha,
  periodoDigitado,
  type RegraNaTela,
} from '@/lib/regras-do-publico';

/**
 * De quais campanhas a regra da conversão olha: as dos últimos N dias (padrão
 * 60) ou uma campanha só, das já disparadas. O período digitado só vale inteiro
 * de 1 a 365 — enquanto não vale, a regra fica com o último que valeu, e ao
 * sair do campo o texto volta a ele.
 */
export function EscopoDaRegra({
  regra,
  numero,
  base,
  campanhas,
  aoMudar,
}: {
  regra: RegraNaTela;
  numero: number;
  /** O começo dos `id` desta regra. */
  base: string;
  /** `null` = carregando. */
  campanhas: CampanhaDaRegra[] | null;
  aoMudar: (regra: RegraNaTela) => void;
}) {
  const periodo = regra.periodo ?? PERIODO_PADRAO_DA_CONVERSAO;
  const [texto, setTexto] = useState(String(periodo));
  // A regra mudou por fora (público salvo, outra campanha): o texto acompanha.
  useEffect(() => setTexto(String(periodo)), [periodo]);

  // A campanha gravada que não veio na lista (arquivada, ou a lista ainda carregando) continua escolhível.
  const foraDaLista = Boolean(regra.campanha) && !(campanhas ?? []).some((c) => c.id === regra.campanha);

  return (
    <div className="flex flex-wrap items-end gap-2 px-1">
      <div className="min-w-0 flex-1 basis-56 space-y-1">
        <label htmlFor={`${base}-campanha`} className="text-xs font-medium text-tinta">
          De qual campanha (regra {numero})
        </label>
        <Select
          id={`${base}-campanha`}
          value={regra.campanha ?? ''}
          onChange={(e) => aoMudar(escolherCampanha(regra, e.target.value))}
        >
          <option value="">Qualquer campanha do período</option>
          {foraDaLista && <option value={regra.campanha}>{campanhas === null ? 'Carregando…' : 'Campanha escolhida'}</option>}
          {(campanhas ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.nome} · {formatarData(c.quando)}
            </option>
          ))}
        </Select>
      </div>
      {!regra.campanha && (
        <div className="w-40 shrink-0 space-y-1">
          <label htmlFor={`${base}-periodo`} className="text-xs font-medium text-tinta">
            Período (em dias)
          </label>
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="shrink-0 text-sm text-tinta-suave">
              últimos
            </span>
            <Input
              id={`${base}-periodo`}
              type="number"
              inputMode="numeric"
              min={1}
              max={PERIODO_MAXIMO_DA_CONVERSAO}
              step={1}
              value={texto}
              onChange={(e) => {
                setTexto(e.target.value);
                const n = periodoDigitado(e.target.value);
                if (n !== null) aoMudar(comPeriodo(regra, n));
              }}
              onBlur={() => setTexto(String(periodo))}
              className="numerico"
            />
          </div>
        </div>
      )}
      {campanhas !== null && campanhas.length === 0 && (
        <p className="w-full text-xs text-tinta-suave">Nenhuma campanha disparada ainda: a regra vale quando a primeira sair.</p>
      )}
    </div>
  );
}
