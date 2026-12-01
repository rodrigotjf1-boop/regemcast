'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import { IconeAlerta, IconeCheck, IconeGrafico } from '@/components/app/icones';
import { Card } from '@/components/ui/card';
import { Esqueleto } from '@/components/ui/esqueleto';
import { EstadoErro } from '@/components/ui/estado-erro';
import { mensagemDoErro } from '@/lib/api';
import { formatarDataHora, formatarNumero } from '@/lib/formato';
import { campanhas } from '@/lib/servicos';
import type { AntesDeDisparar as Dados, DicaAntesDeDisparar } from '@/lib/tipos';

/**
 * "Antes de disparar" (plano de conversão, F3): o que já aconteceu com quem vai
 * receber e com a conta — quanto recebeu marketing há pouco, quanto o descanso
 * tira, o ritmo de compra da loja, o que a Meta segurou (131049) e a qualidade
 * do número — e as dicas que saem disso. As contas e as frases são do servidor,
 * por regra fixa (sem IA, sem custo); a tela escreve e põe o link.
 */
export function AntesDeDisparar({
  campanhaId,
  versao = 0,
}: {
  campanhaId: string;
  /** Muda a cada recarga da campanha (editar o público, "Atualizar"): o quadro se refaz. */
  versao?: number;
}) {
  const [dados, setDados] = useState<Dados | null>(null);
  const [erro, setErro] = useState('');
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    // Só a resposta da leitura mais nova vale: recarregar depressa não mistura dois quadros.
    let vivo = true;
    setErro('');
    setDados(null);
    campanhas
      .antesDeDisparar(campanhaId)
      .then((r) => vivo && setDados(r))
      .catch((e) => vivo && setErro(mensagemDoErro(e)));
    return () => {
      vivo = false;
    };
  }, [campanhaId, versao, tentativa]);

  return (
    <Card className="anima-entrada">
      <section aria-labelledby="titulo-antes-de-disparar" className="space-y-4">
        <div className="min-w-0 space-y-1">
          <h2 id="titulo-antes-de-disparar" className="text-base font-semibold text-tinta">
            Antes de disparar
          </h2>
          <p className="text-xs leading-relaxed text-tinta-suave">
            O que já aconteceu com quem vai receber e com a conta, e o que isso sugere. Regras fixas, sem custo.
          </p>
        </div>

        {erro ? (
          <EstadoErro titulo="Não consegui montar o quadro" mensagem={erro} aoTentarDeNovo={() => setTentativa((t) => t + 1)} />
        ) : !dados ? (
          <div role="status" aria-label="Montando o quadro" className="space-y-2">
            <Esqueleto className="h-12 w-full" />
            <Esqueleto className="h-12 w-full" />
            <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Esqueleto key={i} className="h-16 w-full" />
              ))}
            </div>
          </div>
        ) : (
          <Quadro dados={dados} />
        )}
      </section>
    </Card>
  );
}

const QUALIDADE: Record<string, string> = { verde: 'Boa', amarela: 'Em atenção', vermelha: 'Ruim', desconhecida: 'Sem informação' };

function Quadro({ dados }: { dados: Dados }) {
  const { publico, recebeuMarketing, descanso, limiteDaMeta, ritmo, qualidade } = dados;
  const parte = (n: number) => `${Math.round((n / Math.max(publico, 1)) * 100)}% do público`;

  return (
    <div className="space-y-4">
      {dados.dicas.length ? (
        <ul className="space-y-2" aria-label="Dicas">
          {dados.dicas.map((d) => (
            <ItemDaDica key={d.chave} dica={d} />
          ))}
        </ul>
      ) : null}

      {publico > 0 ? (
        <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-4">
          <Numero rotulo="Vão receber" valor={formatarNumero(publico)} apoio={publico === 1 ? 'pessoa esperando o envio' : 'pessoas esperando o envio'} />
          {recebeuMarketing.map((r) => (
            <Numero
              key={r.dias}
              rotulo={r.dias === 1 ? 'Marketing nas últimas 24 h' : `Marketing em ${r.dias} dias`}
              valor={formatarNumero(r.pessoas)}
              apoio={`${parte(r.pessoas)} recebeu de outra campanha`}
            />
          ))}
          {dados.marketing ? (
            <Numero
              rotulo="Descanso desta campanha"
              valor={descanso.dias ? `${descanso.dias} ${descanso.dias === 1 ? 'dia' : 'dias'}` : 'Sem descanso'}
              apoio={descanso.dias ? `Tira ${formatarNumero(descanso.tira)} na hora do envio` : 'Quem recebeu há pouco recebe de novo'}
            />
          ) : null}
          {dados.marketing && limiteDaMeta.enviadas > 0 ? (
            <Numero
              rotulo={`Meta segurou (${limiteDaMeta.periodoDias} dias)`}
              valor={`${Math.round((limiteDaMeta.seguradas / limiteDaMeta.enviadas) * 100)}%`}
              apoio={`${formatarNumero(limiteDaMeta.seguradas)} de ${formatarNumero(limiteDaMeta.enviadas)} de marketing (131049)`}
            />
          ) : null}
          {qualidade ? (
            <Numero
              rotulo="Qualidade do número"
              valor={QUALIDADE[qualidade.numero] ?? 'Sem informação'}
              apoio={qualidade.lidaEm ? `Lida em ${formatarDataHora(qualidade.lidaEm)}` : 'Como a Meta informou'}
            />
          ) : null}
        </dl>
      ) : null}

      {ritmo && ritmo.diaDosOitenta !== null ? (
        <section aria-labelledby="titulo-ritmo" className="space-y-2">
          <h3 id="titulo-ritmo" className="flex items-center gap-1.5 text-sm font-semibold text-tinta">
            <IconeGrafico className="h-4 w-4 text-tinta-suave" />
            Ritmo de compra depois das campanhas
          </h3>
          <p className="text-xs leading-relaxed text-tinta-suave">
            A parte dos pedidos feita até cada dia depois de a mensagem chegar ({formatarNumero(ritmo.pedidos)} pedidos das mensagens dos últimos{' '}
            {ritmo.periodoDias} dias que já tiveram os {ritmo.janelaDias} dias).
          </p>
          <ol className="flex flex-wrap gap-1.5">
            {ritmo.porDia.map((d) => {
              const marco = d.dia === ritmo.diaDosOitenta;
              return (
                <li
                  key={d.dia}
                  className={`numerico rounded-md px-2 py-1 text-xs ${marco ? 'bg-acento text-acento-contraste' : 'bg-superficie-2 text-tinta'}`}
                >
                  {d.dia === 1 ? '1º dia' : `até ${d.dia}º`} · {Math.round(d.acumulado * 100)}%
                  {marco ? <span className="sr-only"> (8 em cada 10 pedidos)</span> : null}
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}

      {dados.vendas.atualizadasAte ? (
        <p className="text-xs text-tinta-suave">
          Pedidos do Cardápio Web lidos até {formatarDataHora(dados.vendas.atualizadasAte)} (a leitura é a cada 30 minutos).
        </p>
      ) : null}
    </div>
  );
}

const ESTILO_DA_DICA: Record<DicaAntesDeDisparar['tom'], { caixa: string; icone: string; rotulo: string }> = {
  atencao: { caixa: 'border-atencao/30 bg-atencao/10', icone: 'text-atencao', rotulo: 'Atenção' },
  informacao: { caixa: 'border-borda bg-superficie-2/60', icone: 'text-acento-forte', rotulo: 'Para saber' },
  ok: { caixa: 'border-sucesso/30 bg-sucesso/10', icone: 'text-sucesso', rotulo: 'Em ordem' },
};

const LINK_DA_DICA: Record<NonNullable<DicaAntesDeDisparar['tela']>, { href: string; rotulo: string }> = {
  conta: { href: '/conta', rotulo: 'Abrir Conta e usuários' },
  integracoes: { href: '/integracoes', rotulo: 'Abrir Integrações' },
};

function ItemDaDica({ dica }: { dica: DicaAntesDeDisparar }) {
  const estilo = ESTILO_DA_DICA[dica.tom];
  const link = dica.tela ? LINK_DA_DICA[dica.tela] : null;
  return (
    <li className={`flex gap-2.5 rounded-lg border p-3 ${estilo.caixa}`}>
      {dica.tom === 'ok' ? (
        <IconeCheck className={`mt-0.5 h-4 w-4 shrink-0 ${estilo.icone}`} />
      ) : dica.tom === 'atencao' ? (
        <IconeAlerta className={`mt-0.5 h-4 w-4 shrink-0 ${estilo.icone}`} />
      ) : (
        // Informação não é alerta: um ponto neutro, como os itens da saúde da conta.
        <span aria-hidden="true" className="mx-[5px] mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-tinta-suave" />
      )}
      <div className="min-w-0 space-y-1 text-sm leading-relaxed text-tinta">
        <p className="[overflow-wrap:anywhere]">
          <span className="sr-only">{estilo.rotulo}: </span>
          {dica.texto}
        </p>
        {link ? (
          <Link href={link.href} className="text-xs font-medium text-acento-forte underline underline-offset-4">
            {link.rotulo}
          </Link>
        ) : null}
      </div>
    </li>
  );
}

function Numero({ rotulo, valor, apoio }: { rotulo: string; valor: string; apoio: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-superficie-2/60 p-3">
      <dt className="text-xs text-tinta-suave">{rotulo}</dt>
      <dd className="numerico break-words text-lg font-semibold text-tinta">{valor}</dd>
      <dd className="text-xs leading-snug text-tinta-suave">{apoio}</dd>
    </div>
  );
}
