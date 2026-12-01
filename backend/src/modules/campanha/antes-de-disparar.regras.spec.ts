import {
  dicasAntesDeDisparar,
  montarRitmo,
  recebeuAte,
  RITMO_AMOSTRA_MINIMA,
  RITMO_JANELA_DIAS,
  type DadosDasDicas,
  type Dica,
  type LinhaDoRitmo,
} from './antes-de-disparar.regras';

/** O ritmo com 20 pedidos: 10 no 1º dia, 6 no 2º (80% no 2º), 2 no 3º, 2 no 5º. */
const RITMO_DO_2: LinhaDoRitmo[] = [
  { dia: 1, pedidos: 10 },
  { dia: 2, pedidos: 6 },
  { dia: 3, pedidos: 2 },
  { dia: 5, pedidos: 2 },
];

function dados(extra: Partial<DadosDasDicas> = {}): DadosDasDicas {
  return {
    publico: 100,
    status: 'rascunho',
    marketing: true,
    recebeu: [],
    descansoDias: 3,
    descansoDaConta: 3,
    ritmo: montarRitmo(RITMO_DO_2),
    limite: { enviadas: 0, seguradas: 0, seguradasDoPublico24h: 0 },
    qualidade: 'verde',
    ...extra,
  };
}
const chaves = (d: Dica[]) => d.map((x) => x.chave);
const da = (d: Dica[], chave: string) => d.find((x) => x.chave === chave);

describe('recebeuAte — a mesma soma do descanso (enviada_em >= now() - n dias)', () => {
  const linhas = [
    { dias: 0, pessoas: 1 },
    { dias: 1, pessoas: 2 },
    { dias: 3, pessoas: 4 },
    { dias: 8, pessoas: 8 },
  ];
  it.each([
    [0, 1],
    [1, 3],
    [2, 3],
    [3, 7],
    [7, 7],
    [8, 15],
  ])('até %i dias: %i', (n, esperado) => expect(recebeuAte(linhas, n)).toBe(esperado));
});

describe('montarRitmo', () => {
  it('o dia dos 8 em 10 e o intervalo sugerido (o dia + 1), com os 10 dias e o acumulado', () => {
    const r = montarRitmo(RITMO_DO_2);
    expect(r).toMatchObject({ pedidos: 20, diaDosOitenta: 2, intervaloDias: 3, janelaDias: RITMO_JANELA_DIAS });
    expect(r.porDia).toHaveLength(RITMO_JANELA_DIAS);
    expect(r.porDia[0]).toEqual({ dia: 1, pedidos: 10, acumulado: 0.5 });
    expect(r.porDia[1]).toEqual({ dia: 2, pedidos: 6, acumulado: 0.8 });
    expect(r.porDia[3]).toEqual({ dia: 4, pedidos: 0, acumulado: 0.9 });
    expect(r.porDia[9].acumulado).toBe(1);
  });

  it('exatamente 8 em 10 vale para o dia; um a menos, não', () => {
    // 30 pedidos: 24 no 1º dia = 80% → 1º dia, intervalo 2.
    expect(montarRitmo([{ dia: 1, pedidos: 24 }, { dia: 7, pedidos: 6 }])).toMatchObject({ diaDosOitenta: 1, intervaloDias: 2 });
    // 23 no 1º dia (76%): os 80% só chegam no 7º.
    expect(montarRitmo([{ dia: 1, pedidos: 23 }, { dia: 7, pedidos: 7 }])).toMatchObject({ diaDosOitenta: 7, intervaloDias: 8 });
    // 25 pedidos: 12 no 1º (48%), 15 no 4º (60%), 25 no 6º. Os 80% (20) só no 6º.
    expect(
      montarRitmo([
        { dia: 1, pedidos: 12 },
        { dia: 4, pedidos: 3 },
        { dia: 6, pedidos: 10 },
      ]).diaDosOitenta,
    ).toBe(6);
  });

  it(`com menos de ${RITMO_AMOSTRA_MINIMA} pedidos não afirma o ritmo`, () => {
    const r = montarRitmo([{ dia: 1, pedidos: RITMO_AMOSTRA_MINIMA - 1 }]);
    expect(r).toMatchObject({ pedidos: RITMO_AMOSTRA_MINIMA - 1, diaDosOitenta: null, intervaloDias: null });
    expect(montarRitmo([]).porDia.every((d) => d.acumulado === 0)).toBe(true);
  });

  it('dia fora da janela não entra na conta', () => {
    expect(montarRitmo([...RITMO_DO_2, { dia: 11, pedidos: 50 }]).pedidos).toBe(20);
  });
});

describe('dicasAntesDeDisparar', () => {
  it('público vazio: só diz que não há para quem mandar', () => {
    expect(chaves(dicasAntesDeDisparar(dados({ publico: 0 })))).toEqual(['vazio']);
  });

  it('tudo em ordem: descanso sem tirar ninguém, o ritmo, a Meta sem segurar e a qualidade boa', () => {
    const d = dicasAntesDeDisparar(dados({ limite: { enviadas: 500, seguradas: 0, seguradasDoPublico24h: 0 } }));
    expect(d.map((x) => [x.chave, x.tom])).toEqual([
      ['ritmo', 'informacao'],
      ['descanso', 'ok'],
      ['seguradas_30d', 'ok'],
      ['qualidade', 'ok'],
    ]);
    expect(da(d, 'ritmo')?.texto).toBe(
      '8 em cada 10 pedidos depois das suas campanhas saem até o 2º dia (20 pedidos das mensagens que saíram nos últimos 60 dias, só as entregues há 10 dias ou mais). Intervalo sugerido entre duas campanhas para a mesma pessoa: 3 dias.',
    );
  });

  it('o descanso diz quantos tira e a parte do público', () => {
    const d = dicasAntesDeDisparar(dados({ recebeu: [{ dias: 2, pessoas: 25 }] }));
    expect(da(d, 'descanso')).toMatchObject({ tom: 'informacao' });
    expect(da(d, 'descanso')?.texto).toContain('O descanso de 3 dias tira 25 pessoas (25% do público)');
  });

  it('quem recebeu dentro do intervalo e fora do descanso: atenção, com a regra da F2 no rascunho', () => {
    // Intervalo 3 (ritmo do 2º dia), descanso 1: quem recebeu há 2 e 3 dias passa.
    const recebeu = [
      { dias: 1, pessoas: 5 },
      { dias: 2, pessoas: 7 },
      { dias: 3, pessoas: 1 },
      { dias: 4, pessoas: 9 },
    ];
    const d = dicasAntesDeDisparar(dados({ recebeu, descansoDias: 1 }));
    const emCima = da(d, 'ritmo_em_cima');
    expect(emCima?.tom).toBe('atencao');
    expect(emCima?.texto).toBe(
      '8 pessoas deste público receberam campanha de marketing há menos de 3 dias e o descanso de 1 dia não as tira: a campanha anterior ainda está vendendo para elas. Para deixá-las de fora, edite o público: Da base › Montar com regras › "Recebeu campanha" — não, nos últimos 3 dias.',
    );
    expect(chaves(d)[0]).toBe('ritmo_em_cima');
    // Pausada não troca o público.
    const pausada = da(dicasAntesDeDisparar(dados({ recebeu, descansoDias: 1, status: 'pausada' })), 'ritmo_em_cima');
    expect(pausada?.texto).toContain('Esperar alguns dias para retomar evita mandar em cima.');
    expect(pausada?.texto).not.toContain('edite o público');
  });

  it('descanso igual ou maior que o intervalo: nada a dizer de "em cima"', () => {
    const d = dicasAntesDeDisparar(dados({ recebeu: [{ dias: 2, pessoas: 7 }], descansoDias: 3 }));
    expect(da(d, 'ritmo_em_cima')).toBeUndefined();
  });

  it('sem descanso: atenção com quem recebeu nos últimos dias do descanso da conta, e o caminho de Conta', () => {
    const d = dicasAntesDeDisparar(dados({ descansoDias: null, descansoDaConta: 5, recebeu: [{ dias: 4, pessoas: 1 }, { dias: 6, pessoas: 3 }] }));
    const sem = da(d, 'sem_descanso');
    expect(sem).toMatchObject({ tom: 'atencao', tela: 'conta' });
    expect(sem?.texto).toContain('1 pessoa deste público recebeu marketing nos últimos 5 dias e recebe de novo');
    // Conta também sem descanso: a referência é 3 dias.
    const zero = da(dicasAntesDeDisparar(dados({ descansoDias: null, descansoDaConta: 0, recebeu: [{ dias: 3, pessoas: 2 }] })), 'sem_descanso');
    expect(zero?.texto).toContain('2 pessoas deste público receberam marketing nos últimos 3 dias');
    // Sem ninguém recente, sem aviso.
    expect(da(dicasAntesDeDisparar(dados({ descansoDias: null, recebeu: [{ dias: 9, pessoas: 2 }] })), 'sem_descanso')).toBeUndefined();
  });

  it('131049: quem foi segurado nas últimas 24 h (atenção) e a taxa de 30 dias', () => {
    const d = dicasAntesDeDisparar(dados({ limite: { enviadas: 400, seguradas: 30, seguradasDoPublico24h: 1 } }));
    expect(da(d, 'segurada_24h')).toMatchObject({ tom: 'atencao' });
    expect(da(d, 'segurada_24h')?.texto).toContain('1 pessoa deste público teve uma mensagem de marketing segurada pela Meta (131049) nas últimas 24 horas');
    expect(da(d, 'seguradas_30d')).toMatchObject({ tom: 'informacao' });
    expect(da(d, 'seguradas_30d')?.texto).toContain('A Meta segurou 8% das mensagens de marketing dos últimos 30 dias (30 de 400, erro 131049)');
    // Sem marketing aceito no período, nada.
    expect(da(dicasAntesDeDisparar(dados()), 'seguradas_30d')).toBeUndefined();
  });

  it('sem vendas: manda ligar o Cardápio Web em Integrações; com poucos pedidos, diz quantos', () => {
    const sem = da(dicasAntesDeDisparar(dados({ ritmo: null })), 'ritmo_sem_vendas');
    expect(sem).toMatchObject({ tom: 'informacao', tela: 'integracoes' });
    const pouco = da(dicasAntesDeDisparar(dados({ ritmo: montarRitmo([{ dia: 1, pedidos: 7 }]) })), 'ritmo_pouco');
    expect(pouco?.texto).toContain('7 nas mensagens que saíram nos últimos 60 dias');
    expect(pouco?.texto).toContain(`a partir de ${RITMO_AMOSTRA_MINIMA}`);
  });

  it('modelo que não é de marketing: sem descanso, sem "em cima", sem 131049', () => {
    const d = dicasAntesDeDisparar(
      dados({
        marketing: false,
        descansoDias: null,
        recebeu: [{ dias: 1, pessoas: 50 }],
        limite: { enviadas: 400, seguradas: 30, seguradasDoPublico24h: 3 },
      }),
    );
    expect(chaves(d)).toEqual(['nao_marketing', 'ritmo', 'qualidade']);
  });

  it('qualidade: em atenção e ruim pedem atenção; sem nota informa; sem número fica quieto', () => {
    expect(da(dicasAntesDeDisparar(dados({ qualidade: 'amarela' })), 'qualidade')).toMatchObject({ tom: 'atencao' });
    expect(da(dicasAntesDeDisparar(dados({ qualidade: 'vermelha' })), 'qualidade')?.texto).toMatch(/^Qualidade do número: Ruim\./);
    expect(da(dicasAntesDeDisparar(dados({ qualidade: 'desconhecida' })), 'qualidade')?.tom).toBe('informacao');
    expect(da(dicasAntesDeDisparar(dados({ qualidade: null })), 'qualidade')).toBeUndefined();
  });

  it('a ordem: atenção, informação, ok — e dentro do tom, a ordem em que nasceram', () => {
    const d = dicasAntesDeDisparar(
      dados({
        qualidade: 'amarela',
        descansoDias: 1,
        recebeu: [{ dias: 2, pessoas: 7 }],
        limite: { enviadas: 100, seguradas: 5, seguradasDoPublico24h: 2 },
      }),
    );
    expect(d.map((x) => x.tom)).toEqual([...d.map((x) => x.tom)].sort((a, b) => ['atencao', 'informacao', 'ok'].indexOf(a) - ['atencao', 'informacao', 'ok'].indexOf(b)));
    expect(chaves(d).slice(0, 3)).toEqual(['ritmo_em_cima', 'segurada_24h', 'qualidade']);
  });
});
