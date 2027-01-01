/**
 * Formatos que a API devolve. Espelho tipado do backend — sem `any`.
 *
 * REGRA: só entra aqui campo que o servidor realmente manda. Campo inventado
 * não quebra o build, mas nunca chega preenchido — e o texto da interface que
 * depende dele simplesmente não aparece, sem erro nenhum para investigar.
 * Cada bloco abaixo diz de qual rota e de qual tipo do backend ele é espelho.
 */

export type Papel = 'dono' | 'operador';
export type StatusUsuario = 'ativo' | 'suspenso';
export type StatusConta = 'aprovada' | 'ativa' | 'suspensa' | 'cancelada';
export type StatusAssinatura = 'cortesia' | 'ativa' | 'inadimplente' | 'cancelada';

/** `UsuarioSessao` do backend (GET /auth/eu, POST /auth/login). */
export interface UsuarioSessao {
  id: string;
  nome: string;
  email: string;
  papel: Papel;
}

/** `ContaSessao` do backend: o recorte da conta que vem junto da sessão. */
export interface ContaSessao {
  id: string;
  nome: string;
  timezone: string;
  status: StatusConta;
}

/** `RespostaEu` do backend. Conta e usuário vêm sempre — nunca nulos. */
export interface Sessao {
  usuario: UsuarioSessao;
  conta: ContaSessao;
}

/**
 * `RespostaSessao`: o que login e aceite de convite devolvem.
 *
 * Não existe `token` aqui porque o servidor não manda um: a sessão viaja só no
 * cookie httpOnly que a própria API grava, e o JavaScript da página nunca vê a
 * credencial.
 */
export interface SessaoCriada extends Sessao {
  /** Quando esta sessão expira, em ISO 8601. */
  expiraEm: string;
}

/** `ContaDados` do backend (GET /conta e resposta do PATCH /conta). */
export interface Conta {
  id: string;
  nome: string;
  cnpj: string | null;
  timezone: string;
  status: StatusConta;
  /** Descanso entre campanhas de marketing, em dias; 0 = desligado. Ausente numa API anterior. */
  descansoMarketingDias?: number;
}

/** `PlanoResumo`: catálogo da distribuição, só a parte que o cliente vê. */
export interface Plano {
  codigo: string;
  nome: string;
  disparosMes: number;
}

/** `AssinaturaResumo`: é aqui que mora o ciclo, não no uso. */
export interface Assinatura {
  status: StatusAssinatura;
  cicloInicio: string;
  cicloFim: string;
  gratisAte: string | null;
}

/** `UsoResumo`: consumo do ciclo corrente. Sem plano definido, não há teto. */
export interface UsoCiclo {
  disparos: number;
  teto: number | null;
  restantes: number | null;
}

/** `ContaResumo` (GET /conta). Painel e tela de conta compartilham. */
export interface ResumoConta {
  conta: Conta;
  plano: Plano | null;
  assinatura: Assinatura | null;
  uso: UsoCiclo;
  /**
   * A conta está ligada ao Regem: não paga e não tem teto do plano enquanto a
   * integração estiver ativa. Ausente só numa API mais antiga que a tela.
   */
  gratisPeloRegem?: boolean;
  /** Algum número guarda conversas (coexistência com "sim"): mostra o menu Conversas. */
  conversasHabilitadas: boolean;
  /** Pedidos de disparo de outro produto da DMS esperando aprovação (Hub DMS, F5 parte B). Ausente numa API antiga. */
  aprovacoesEsperando?: number;
}

// ---------------------------------------------- aprovação de disparos (F5)

/** A situação de um pedido de aprovação (pacote comum do Hub DMS, seção 11). */
export type SituacaoDoPedido = 'aguardando' | 'aprovado' | 'executando' | 'executado' | 'recusado' | 'vencido' | 'cancelado' | 'falhou';

/** O pedido como a API devolve (o `pedidoPublico` do pacote). */
export interface PedidoDeAprovacao {
  id: string;
  acao: string;
  risco: 'R2' | 'R3';
  situacao: SituacaoDoPedido;
  resumo_do_plano: string;
  criado_em: string;
  vence_em: string;
  decidido_em?: string;
  teto_de_gasto_centavos?: number;
  /** Por que acabou sem executar, ou parou: `plano-mudou`, `pedido-cancelado`, `teto-de-gasto`. */
  motivo?: string;
  motivo_da_recusa?: string;
  tela?: string;
}

/** O plano que a pessoa vê para aprovar (o que o resumo prende). */
export interface PlanoDoDisparo {
  campanha: string;
  aplicativo: string;
  nome: string;
  modelo: { id: string; nome: string; idioma: string; categoria: string | null; cabecalho: string | null; corpo: string; rodape: string | null; botoes: string[] };
  /** De onde sai cada variável do corpo (`[{ origem, valor }]`), com o valor das fixas. */
  variaveis: Array<{ origem: string; valor: string | null }> | null;
  variavelCabecalho: { origem: string; valor: string } | null;
  envio: unknown;
  publico: { rotulo: string | null; destinatarios: number; aceitaram: number; impressao: string };
  custo: { moeda: string | null; estimadoCentavos: number | null };
  cupom: { codigo: string; descricao: string | null } | null;
  /** O "continuar": a campanha parou no teto do pedido anterior, e este a faz seguir para quem falta. */
  continuacao?: { tetoAnteriorCentavos: number } | null;
}

/** Um pedido na tela: o pedido, o plano guardado e quem decidiu. */
export interface PedidoParaTela {
  pedido: PedidoDeAprovacao;
  plano: PlanoDoDisparo;
  campanhaId: string | null;
  pedidoPor: 'agente' | 'pessoa';
  decididoPorNome: string | null;
}

/** `GET /aprovacoes`. */
export interface ListaDeAprovacoes {
  esperando: PedidoParaTela[];
  decididos: PedidoParaTela[];
  podeAprovar: boolean;
  segundoFatorPorApp: boolean;
}

/** `GET /aprovacoes/:id`. `conferido` falso = a Meta não respondeu e o plano não foi conferido agora. */
export interface PedidoAberto extends PedidoParaTela {
  podeAprovar: boolean;
  segundoFatorPorApp: boolean;
  conferido: boolean;
  /** No "continuar": o que a campanha já gastou (o teto aprovado vale para ela inteira e tem de passar disso). */
  gastoAteAquiCentavos?: number | null;
}

/** `POST /aprovacoes/:id/aprovar`: aprovou e disparou, aprovou e o disparo ficou para depois, ou o pedido se encerrou. */
export interface RespostaDaAprovacao {
  pedido: PedidoDeAprovacao;
  resultado: 'executado' | 'adiado' | 'encerrado';
  aviso: string | null;
  campanhaId: string | null;
}

/** O teto do disparo aprovado e o gasto dele, no detalhe da campanha disparada por pedido. */
export interface TetoDoDisparo {
  tetoCentavos: number;
  gastoCentavos: number;
  moeda: string | null;
  pedidoId: string;
  aplicativo: string;
  aprovadoPor: string | null;
  aprovadoEm: string | null;
  semComoContar: 'moeda' | 'tarifa' | null;
}

// ------------------------------------------------------------------ conversas

/** `GET /conversas` — uma conversa na lista. */
export interface ConversaResumo {
  id: string;
  telefone: string;
  /** Nome do contato na base; sem ele, o do perfil no WhatsApp. */
  nome: string | null;
  contatoId: string | null;
  /** Pediu para sair das promoções — ainda pode receber resposta. */
  optOut: boolean;
  naoLidas: number;
  ultimaMensagem: string | null;
  ultimaMensagemEm: string | null;
  /** Até quando dá para responder com texto livre. `null` = janela fechada. */
  janelaAteEm: string | null;
  /** O número da empresa desta conversa. */
  numero: string | null;
}

/** `GET /conversas/:id/mensagens` — uma mensagem. */
export interface MensagemDaConversa {
  id: string;
  direcao: 'entrada' | 'saida';
  /** cliente | celular | painel | historico | campanha */
  origem: string;
  tipo: string;
  texto: string | null;
  temMidia: boolean;
  midiaMime: string | null;
  midiaNome: string | null;
  /** Só saída: enviando | enviada | entregue | lida | falhou */
  status: string | null;
  erroCodigo: number | null;
  erroTitulo: string | null;
  /** Quem respondeu pelo painel. */
  enviadaPor: string | null;
  criadaEm: string;
}

/** `UsuarioResumo` (GET /conta/usuarios). */
export interface UsuarioDaConta {
  id: string;
  nome: string;
  email: string;
  papel: Papel;
  status: StatusUsuario;
  ultimoLoginEm: string | null;
  criadoEm: string;
  /** Aprova disparos pedidos por outro produto da DMS: o dono sempre; outro acesso, se o dono deu a permissão. */
  aprovaDisparos?: boolean;
}

/**
 * `PreviaConvite` (GET /auth/convite/:token).
 *
 * Não existe `expiraEm` na resposta: o convite ou está valendo — e a prévia
 * responde — ou já venceu, e a rota devolve 404 com o motivo em pt-BR.
 */
export interface ConvitePendente {
  email: string;
  nome: string;
  empresa: string | null;
}

// --------------------------------------------------------------- WhatsApp

/** `GET /whatsapp/config` — o que o Embedded Signup precisa. Nada aqui é segredo. */
export interface ConfigSignup {
  appId: string;
  configId: string;
  graphVersao: string;
  /**
   * O que o dono declara ao trazer a agenda do WhatsApp Business. Vem do
   * servidor para a tela mostrar exatamente o texto que a auditoria grava.
   */
  declaracaoIntegracao: string;
}

export type QualidadeNumero = 'verde' | 'amarela' | 'vermelha' | 'desconhecida';
export type StatusNumero = 'pendente' | 'registrado' | 'suspenso' | 'removido';

/**
 * Estado da cópia dos dados do app do celular (coexistência).
 *
 * `nao_se_aplica` é o caso do número dedicado — não há app de onde copiar.
 */
export type SincronizacaoNumero =
  | 'nao_se_aplica'
  | 'pendente'
  | 'sincronizando'
  | 'concluida'
  | 'expirada'
  | 'falhou';

export interface NumeroWhatsapp {
  phoneNumberId: string;
  telefone: string | null;
  nome: string | null;
  qualidade: QualidadeNumero;
  /** Teto de usuários únicos por 24h. `null` = ilimitado. Ausente = a Meta não disse. */
  tierLimite: number | null;
  tierNome: string | null;
  status: StatusNumero;
  /** O número também segue no app WhatsApp Business do celular. */
  coexistencia: boolean;
  sincronizacao: SincronizacaoNumero;
  sincronizacaoEm: string | null;
  onboardadoEm: string | null;
  /**
   * Horas que faltam para o prazo de 24h da Meta. `null` = não há prazo
   * correndo. O servidor calcula para a tela não precisar conhecer a regra.
   */
  horasParaSincronizar: number | null;
  /** Teto de mensagens por segundo: 20 na coexistência, 80 no número dedicado. */
  vazaoMaxima: number;
  /**
   * Coexistência: trazer os contatos e as conversas do WhatsApp Business?
   * `null` = o dono ainda não respondeu (o que chega fica esperando).
   */
  integrarConversas: boolean | null;
  integrarDecididoEm: string | null;
}

export interface ContaWhatsapp {
  wabaId: string;
  nome: string | null;
  moeda: string | null;
  statusRevisao: string | null;
  conectadaEm: string | null;
  webhookAssinadoEm: string | null;
  /** Quando a autorização do cliente vence. Nulo = a Meta não informou prazo. */
  tokenExpiraEm: string | null;
  /**
   * A página de pagamento desta conta na Meta (cartão, moeda, fuso). A Meta
   * cobra as mensagens direto da conta do WhatsApp do cliente. Nulo enquanto o
   * servidor não souber montar o endereço.
   */
  pagamentoUrl?: string | null;
}

/** O sinal de três estados da saúde — mais "ainda não conferimos com a Meta". */
export type SinalDeEnvio = 'pode_enviar' | 'com_restricao' | 'bloqueado' | 'desconhecido';

/** Um item da saúde da conta: a conta, a empresa, o aplicativo, cada número, o pagamento e a conexão. */
export interface ItemDaSaude {
  /** `conta`, `empresa`, `aplicativo`, `numero:<id>`, `pagamento` ou `conexao`. */
  chave: string;
  rotulo: string;
  sinal: SinalDeEnvio;
  /** O estado, numa linha. */
  resumo: string;
  /** O que impede ou limita, cada um com o que fazer. Vazio quando está tudo certo. */
  problemas: ErroQueGuia[];
}

/**
 * `GET /whatsapp/saude` — "posso enviar agora e, se não, o que eu resolvo?".
 * O servidor monta a partir do `health_status` da Meta; a tela só mostra.
 */
export interface SaudeDaConta {
  sinal: SinalDeEnvio;
  titulo: string;
  resumo: string;
  /** Quando a Meta foi consultada. Nulo = nunca. */
  lidaEm: string | null;
  itens: ItemDaSaude[];
}

/** `GET /whatsapp/situacao` */
export type SituacaoWhatsapp =
  | { conectado: false }
  | { conectado: true; conta: ContaWhatsapp; numeros: NumeroWhatsapp[] };

/**
 * `GET /campanhas` e `GET /campanhas/:id`
 *
 * `porStatus` é contado no banco a cada leitura, não guardado. Contador
 * denormalizado precisa ser mantido no envio E no webhook, e o dia em que um
 * dos dois falha o número na tela mente sem ninguém perceber.
 */
export interface ResumoCampanha {
  id: string;
  nome: string;
  modeloNome: string;
  modeloIdioma: string;
  status: string;
  /**
   * Por que pausou: a conexão com a Meta caiu, acabaram os disparos do plano,
   * falta pagamento do plano, o dono pausou, a Meta recusou o modelo (`modelo`)
   * ou recusou por um problema da conta do WhatsApp na Meta (`conta_meta`:
   * pagamento, restrição, registro do número).
   */
  pausaMotivo: 'conexao' | 'teto_plano' | 'inadimplencia' | 'manual' | 'modelo' | 'conta_meta' | 'orcamento' | 'teto_aprovado' | null;
  /** O teto do disparo aprovado pelo pedido e o gasto dele (Hub DMS, F5 parte B). Só em `GET /campanhas/:id`. */
  tetoDoDisparo?: TetoDoDisparo | null;
  /** Só na pausa pelo orçamento de disparos: qual teto encheu, em uma frase pronta do servidor. */
  pausaTexto?: string | null;
  /** Só na pausa pelo orçamento de disparos: quando a campanha volta sozinha (a virada do período). */
  pausaAte?: string | null;
  /** O erro da Meta que pausou a campanha, quando a pausa nasceu de um. */
  pausaErro?: ErroQueGuia | null;
  /** Por que as mensagens falharam, do motivo mais comum para o menos. Só em `GET /campanhas/:id`. */
  falhasPorMotivo?: Array<{ total: number; erro: ErroQueGuia }>;
  /** Quanto a campanha custa na Meta. Só em `GET /campanhas/:id`. */
  custo?: CustoNaMeta | null;
  /** De onde sai a variável do título do modelo; nulo quando o modelo não tem. */
  variavelCabecalho?: { origem: VariavelDeLista['origem']; valor: string } | null;
  /** O arquivo do topo escolhido nesta campanha (`midia:<id>`); nulo = o do modelo. */
  midiaCabecalho?: string | null;
  /** O código do cupom digitado nesta campanha; nulo = o do modelo. */
  cupomCodigo?: string | null;
  criadoEm: string;
  iniciadaEm: string | null;
  concluidaEm: string | null;
  porStatus: Record<string, number>;
  total: number;
  /** Lista de contatos de onde saiu o público; nulo quando os números foram digitados. */
  listaNome: string | null;
  /** A categoria do modelo, traduzida (marketing, utilidade, autenticação). */
  modeloCategoria?: string | null;
  /** De onde saiu o público e o nome dele no cartão ("Toda a base", "Pedem à noite"…). */
  publicoOrigem?: OrigemDaCampanha | null;
  publicoRotulo?: string | null;
  /** Com o público montado com regras: as regras e a parte usadas na montagem. */
  publicoRegras?: { regras: RegraDoPublico[]; parte: { de: number; ate: number } | null } | null;
  /** O público salvo de onde vieram as regras, quando veio de um. */
  publicoSalvoId?: string | null;
  /** O que a tela de edição usa para reabrir a campanha como ela está. */
  modeloId: string | null;
  listaId: string | null;
  janelaDias: number[];
  /** 'HH:MM:SS' no fuso da conta. */
  janelaInicio: string | null;
  janelaFim: string | null;
  pausaSegundos: number;
  maxPorDia: number | null;
  maxPorSemana: number | null;
  maxPorMes: number | null;
  /**
   * Campanha ativa que está esperando, e até quando. Não é pausa: ela continua
   * sozinha. `limite_meta` — a conta já alcançou as pessoas que a Meta permite
   * em 24 h; `ritmo` — a Meta pediu para desacelerar.
   */
  espera: { motivo: 'limite_meta' | 'ritmo'; ate: string | null; limite: number | null } | null;
  /** Quantas pessoas responderam à mensagem. Ausente numa API anterior. */
  respondidas?: number;
  /** O descanso desta campanha, em dias; nulo = sem descanso. */
  descansoDias?: number | null;
  /** O aplicativo conectado que montou a campanha (ex.: `liame`); vazio = uma pessoa, na tela. */
  integracaoProduto?: string | null;
  /** O grupo de controle (F5): quanto do público e quantas pessoas NÃO recebem; nulo = sem grupo. Fora de `total`. */
  grupoDeControle?: { percentual: number; pessoas: number } | null;
}

/** O que dá para mudar numa campanha já montada. A tela manda só o que mexeu. */
export type EditarCampanha = Partial<
  Omit<NovaCampanha, 'janelaInicio' | 'janelaFim' | 'maxPorDia' | 'maxPorSemana' | 'maxPorMes'>
> & {
  /** `null` tira o horário/limite; ausente deixa como está. */
  janelaInicio?: string | null;
  janelaFim?: string | null;
  maxPorDia?: number | null;
  maxPorSemana?: number | null;
  maxPorMes?: number | null;
};

/** O que `DELETE /campanhas/:id` fez de fato. */
export interface ResultadoExclusaoCampanha {
  resultado: 'apagada' | 'cancelada' | 'arquivada';
}

/**
 * Um erro da Meta do jeito que a tela mostra: o que houve, o que fazer, quem
 * resolve e por onde. O servidor monta a partir do código — a tela não traduz.
 */
export interface ErroQueGuia {
  /** O código da Meta; nulo quando a falha é nossa (rede, valor que faltou). */
  codigo: number | null;
  titulo: string;
  explicacao: string;
  acao: string | null;
  quem: 'voce' | 'nos' | 'ninguem' | null;
  /** A tela do Regemcast onde se resolve. */
  tela: 'whatsapp' | 'modelos' | 'contatos' | 'bloqueios' | null;
  /** O endereço que a própria Meta mandou para resolver (pagamento, termos). */
  link: { rotulo: string; url: string } | null;
  /** A frase da Meta, crua. */
  daMeta: string | null;
}

/**
 * `GET /campanhas/:id/destinatarios`
 *
 * `enviada` e `entregue` são estados diferentes: o primeiro diz que a Meta
 * aceitou, o segundo que chegou ao aparelho. Confundir os dois é o defeito que
 * faz uma campanha marcar 100% de sucesso com 100% de falha.
 */
export interface DestinatarioCampanha {
  id: string;
  telefone: string;
  status: string;
  erroTitulo: string | null;
  erroDetalhe: string | null;
  /** A falha, com o que fazer. Nulo em quem não falhou. */
  erro?: ErroQueGuia | null;
  enviadaEm: string | null;
  entregueEm: string | null;
  lidaEm: string | null;
  falhouEm: string | null;
}

/** Corpo de `POST /campanhas`. */
/** De onde sai o valor de uma variável numa campanha por lista. */
export interface VariavelDeLista {
  /**
   * `cashback_saldo` e `cashback_validade` vêm do Cardápio Web: a campanha que
   * usa uma delas só vai para quem tem cashback válido.
   */
  origem: 'fixo' | 'nome' | 'primeiro_nome' | 'cashback_saldo' | 'cashback_validade';
  /** O texto (fixo) ou o que usar quando o contato não tem o dado (nome, data de vencimento). */
  valor: string;
}

export interface NovaCampanha {
  nome: string;
  modeloNome: string;
  modeloIdioma: string;
  modeloId?: string;
  modeloCategoria?: string;
  /** Números digitados (até 500). Use OU isto OU `listaId`. */
  destinatarios?: Array<{ telefone: string; variaveis?: string[] }>;
  /** Lista de contatos que recebe a campanha. */
  listaId?: string;
  /** Um público da base (toda a base, importação, perfil, público pronto), em vez de lista. Use UM dos três. */
  daBase?: PublicoDaCampanha;
  /** Variáveis, em ordem, quando o público sai da base (lista ou público da base). */
  variaveisLista?: VariavelDeLista[];
  /** A variável do título, quando o modelo tem uma. */
  variavelCabecalho?: VariavelDeLista;
  /** O arquivo do topo desta campanha (`midia:<id>`); nulo = o do modelo. */
  midiaCabecalho?: string | null;
  /** O código do botão de copiar desta campanha; nulo = o do modelo. */
  cupomCodigo?: string | null;
  /** 0 = domingo … 6 = sábado. Vazio = qualquer dia. */
  janelaDias?: number[];
  /** HH:MM, no fuso da conta. */
  janelaInicio?: string;
  janelaFim?: string;
  /** Segundos entre uma mensagem e a próxima. */
  pausaSegundos?: number;
  maxPorDia?: number;
  maxPorSemana?: number;
  maxPorMes?: number;
  /** Só o dono: enviar mesmo para quem está em descanso. */
  ignorarDescanso?: boolean;
  /** Grupo de controle (F5): 10% do público NÃO recebe, para medir quanto a campanha vende a mais. */
  grupoDeControle?: boolean;
}

/**
 * `GET /whatsapp/modelos`
 *
 * `categoria` e `status` chegam em português, mas como **texto livre**: se a
 * Meta inventar um valor novo, ele aparece cru em vez de sumir. Por isso não
 * são união de literais aqui — seria uma garantia falsa.
 */
export interface ModeloDeMensagem {
  id: string;
  nome: string;
  idioma: string;
  categoria: string;
  status: string;
  /** Por que a Meta recusou. `null` quando não recusou. */
  motivo: string | null;
  cabecalho: string | null;
  corpo: string;
  rodape: string | null;
  /** Quantas variáveis o corpo espera — o maior `{{n}}`, não as ocorrências. */
  variaveis: number;
  botoes: string[];
  /**
   * O que o modelo pede no envio além das variáveis do texto. A mídia, o cupom
   * e a validade da oferta saem do próprio modelo; a variável do título é
   * preenchida na campanha.
   */
  exige?: {
    cabecalho: 'image' | 'video' | 'document' | 'texto' | null;
    oferta: boolean;
    cupomNoBotao: number | null;
    cartoes: unknown[];
    /** O que o disparo ainda não sabe mandar; vazio = sabe tudo. */
    semSuporte: string[];
  };
  /** Os exemplos que a Meta guarda: o endereço do arquivo do topo e dos cartões, e o código do cupom. */
  amostra?: { cabecalho: string | null; cupom: string | null; cartoes: Array<string | null> };
  /** O que o Regemcast guarda do modelo. Nulo = ele já existia na conta da Meta; dá para disparar do mesmo jeito. */
  noRegemcast?: { cabecalhoMidia: string | null; cupom: string | null } | null;
  /**
   * A qualidade que a Meta atribui ao modelo pelo que os destinatários fazem com
   * ele. `desconhecida` = modelo novo, ou a Meta não informou.
   */
  qualidade?: 'verde' | 'amarela' | 'vermelha' | 'desconhecida';
  /** A categoria para a qual a Meta vai mudar o modelo (aviso de 24 horas). */
  categoriaPrevista?: string | null;
  /** A categoria de antes, quando a Meta já mudou o modelo. */
  categoriaAnterior?: string | null;
  /** O que pede atenção neste modelo, em frases prontas do servidor. */
  alertas?: Array<{ tom: 'atencao' | 'erro'; texto: string }>;
}

/** `POST /whatsapp/conectar` */
export interface ResultadoConexao {
  wabaId: string;
  phoneNumberId: string;
  telefone: string | null;
  nome: string | null;
  registrado: boolean;
  /** O número segue também no app do celular. */
  coexistencia: boolean;
  /** A resposta gravada sobre contatos e conversas. `null` = sem resposta ou número dedicado. */
  integrarConversas: boolean | null;
  /** O que ainda falta o cliente fazer, já em pt-BR. */
  pendencias: string[];
}

/** `POST /whatsapp/reconectar` — a autorização de uma conta já conectada, refeita. */
export interface ResultadoReconexao {
  wabaId: string;
  nome: string | null;
  /** Quando a autorização nova vence. Nulo = a Meta não informou prazo. */
  expiraEm: string | null;
  /** O que ficou pendente, já em pt-BR. */
  pendencias: string[];
}

// ------------------------------------------------------------------ contatos

/** Um contato da base, como a tela lista. */
export interface Contato {
  id: string;
  nome: string | null;
  telefone: string;
  /** `true` quando a pessoa pediu para sair. Ela não recebe mais nada. */
  optOut: boolean;
  consentimentoOrigem: string | null;
  consentimentoEm: string | null;
  criadoEm: string;
  /** Do sistema da loja (planilha ou Cardápio Web), quando veio. */
  email?: string | null;
  dataNascimento?: string | null;
  pedidos?: number | null;
  totalGastoCentavos?: number | null;
  ultimoPedidoEm?: string | null;
  /** A Meta recusou o número (131026) em duas campanhas: fora dos envios até "tentar de novo". */
  semWhatsappEm?: string | null;
  /** Das compras sincronizadas: o bairro mais frequente e o jeito de comprar. */
  bairro?: string | null;
  tipoPreferido?: 'entrega' | 'retirada' | 'salao' | null;
  /** Das compras: o período do dia em que mais pede (no fuso da conta) e o produto que mais comprou. */
  periodoPreferido?: Periodo | null;
  produtoFavorito?: string | null;
  segmento?: Segmento;
  /** Quando e como a pessoa saiu (quando saiu). */
  optOutEm?: string | null;
  optOutOrigem?: string | null;
  /** O cashback do Cardápio Web: saldo, o dia em que vence (`AAAA-MM-DD`) e se ainda vale hoje. */
  cashbackCentavos?: number | null;
  cashbackVenceEm?: string | null;
  cashbackValido?: boolean;
}

/** Perfis da base, calculados da última compra e dos pedidos. */
export type Segmento =
  | 'campeoes'
  | 'novos'
  | 'promissores'
  | 'fieis'
  | 'atencao'
  | 'nao_posso_perder'
  | 'em_risco'
  | 'perdidos'
  | 'sem_historico';

export interface ParametrosSegmentacao {
  recenteDias: number;
  ativoDias: number;
  riscoDias: number;
  fielPedidos: number;
}

/** `GET /contatos/segmentos` */
export interface ResumoSegmentos {
  parametros: ParametrosSegmentacao;
  segmentos: {
    id: Segmento;
    nome: string;
    regra: string;
    total: number;
    /** O "M" do RFM: quanto o perfil gastou e o ticket médio. `null` sem valor gasto (ou numa API anterior). */
    gastoCentavos?: number | null;
    ticketMedioCentavos?: number | null;
  }[];
}

/** Públicos prontos a partir das compras (`GET /contatos/publicos`). */
export type Publico =
  | 'vip'
  | 'ticket_alto'
  | 'ticket_medio'
  | 'ticket_baixo'
  | 'um_pedido'
  | 'marco_10'
  | 'entrega'
  | 'retirada'
  | 'salao'
  | 'periodo_cafe'
  | 'periodo_almoco'
  | 'periodo_tarde'
  | 'periodo_noite'
  | 'periodo_madrugada'
  | 'leram_30d'
  | 'responderam_30d'
  | 'nao_leram_3'
  | 'nunca_receberam'
  | 'conversaram_7d'
  | 'cashback'
  | 'cashback_vence_7d'
  | 'bairro'
  | 'aniversario'
  | 'produto';

/** De onde sai o público da campanha (`POST /campanhas/previa` e a montagem). */
export type OrigemDoPublico = 'lista' | 'importacao' | 'base' | 'perfil' | 'regiao' | 'publico' | 'regras';
export type OrigemDaCampanha = OrigemDoPublico | 'numeros';

/** O público escolhido em "Quem recebe": uma lista, ou um público da base. */
export interface PublicoDaCampanha {
  origem: OrigemDoPublico;
  /** A lista ou a importação. */
  origemId?: string;
  segmento?: Segmento;
  uf?: string;
  publico?: Publico;
  publicoValor?: string;
  /** "Montar com regras": o contato precisa cumprir todas. */
  regras?: RegraDoPublico[];
  /**
   * O público salvo de onde vieram as regras. Com ele, o servidor usa as
   * regras GRAVADAS do público salvo — por isso só vai enquanto as regras da
   * tela são as dele.
   */
  publicoSalvoId?: string;
  /** "Mandar só para uma parte": do contato `parteDe` ao `parteAte`, na ordem em que entraram na base. */
  parteDe?: number;
  parteAte?: number;
}

/**
 * O tipo do valor de uma regra: decide a comparação e o campo da tela.
 * `recebeu` (sim/não + dias) e `janela` (sim/não + a janela de 1 a 30 dias) são
 * da conversão.
 */
export type TipoDoCampoDaRegra = 'numero' | 'reais' | 'dias' | 'data' | 'lista' | 'recebeu' | 'janela';

/** As seis comparações; a lista só aceita `=` e `!=`. */
export type ComparacaoDaRegra = '=' | '!=' | '>' | '<' | '>=' | '<=';

/**
 * Uma regra do público: campo + comparação + valor. O valor vai sempre em
 * texto: inteiro (número e dias), reais com ponto ("80.50"), `AAAA-MM-DD`
 * (data) ou o valor da opção (lista).
 */
export interface RegraDoPublico {
  campo: string;
  comparacao: ComparacaoDaRegra;
  valor: string;
  /** Conversão: as campanhas dos últimos N dias (sem `campanha`). */
  periodo?: number;
  /** Conversão: uma campanha só (o id). */
  campanha?: string;
}

/** Um campo que a regra pode usar, como o servidor descreve (`GET /publicos-salvos/campos`). */
export interface CampoDaRegra {
  id: string;
  nome: string;
  grupo: string;
  tipo: TipoDoCampoDaRegra;
  /** As opções fixas de um campo de lista (perfil, estado, jeito de comprar, período). */
  opcoes?: { valor: string; nome: string }[];
  /** As opções que a tela busca na base: os bairros das entregas ou os produtos comprados. */
  opcoesDe?: 'bairros' | 'produtos';
  /** Conversão: a regra leva de quais campanhas — as dos últimos N dias, ou uma só. */
  escopo?: boolean;
  /** Uma frase sobre como o campo conta. */
  ajuda?: string;
}

/** `GET /publicos-salvos/campos` — o catálogo das regras. A tela não guarda lista própria. */
export interface CatalogoDasRegras {
  campos: CampoDaRegra[];
  comparacoes: Record<TipoDoCampoDaRegra, { valor: ComparacaoDaRegra; nome: string }[]>;
  maxRegras: number;
}

/** `GET /publicos-salvos` — regras com nome. Guardam as regras, não as pessoas. */
export interface PublicoSalvo {
  id: string;
  nome: string;
  regras: RegraDoPublico[];
  /** Uma frase por regra, pronta para mostrar. */
  resumo: string[];
  /** Quantos podem receber hoje. Nulo quando o público tem uma regra que não vale mais. */
  total: number | null;
  /** O que impede o público de ser usado como está (uma regra que não vale mais). */
  problema: string | null;
  usos: { campanhas: number; ultimaEm: string | null };
  criadoEm: string;
  atualizadoEm: string;
}

/**
 * O custo de uma campanha na Meta, com as frases e os valores prontos do
 * servidor: a estimativa antes de disparar ("até R$ 96,51"), o gasto e o que
 * ainda pode sair depois. Sem linhas e sem avisos, não há o que mostrar.
 */
export interface CustoNaMeta {
  /** A moeda em que a Meta cobra a conta (ISO 4217). Nulo = a Meta ainda não informou. */
  moeda: string | null;
  /** O que a Meta já cobrou, em centavos. Nulo = não dá para calcular. */
  gastoCentavos: number | null;
  /** O teto do que ainda pode ser cobrado, em centavos. Nulo = não dá para calcular. */
  aSairCentavos: number | null;
  linhas: Array<{ rotulo: string; valor: string; detalhe: string | null }>;
  /** O que falta para a conta ficar completa (tarifa, moeda, aviso de cobrança). */
  avisos: string[];
  nota: string | null;
}

/** Uma permissão de integração, com o texto que o dono lê. */
export interface PermissaoDeIntegracao {
  id: string;
  rotulo: string;
  descricao: string;
}

/**
 * `GET /integracoes/aplicativos` — um produto com acesso à conta pela
 * integração (a porta MCP). Nunca traz o token.
 */
export interface AplicativoConectado {
  id: string;
  produto: string;
  classe: 'dms' | 'externo';
  nome: string;
  prefixo: string;
  escopos: PermissaoDeIntegracao[];
  criadoPor: string | null;
  criadoEm: string;
  ultimoUsoEm: string | null;
  revogadoEm: string | null;
  revogadoPor: string | null;
  /** `distribuicao`: o token emitido pela DMS; `clique`: autorizado pelo dono na página. Ausente no console. */
  via?: 'distribuicao' | 'clique';
  /** A autorização por clique que vale para ele: quem, quando e o texto guardado (a prova). */
  autorizacao?: AutorizacaoGuardada | null;
  /** O que aconteceu com ele, tirado da auditoria, do mais novo para o mais velho. */
  historico?: Array<{ em: string; texto: string }>;
}

/** A conta que pede, no sistema do aplicativo (a autorização por clique, Hub DMS B1). */
export interface ContaQuePede {
  nome: string;
  cnpj: string | null;
  email: string;
  marca: string | null;
}

/** O texto que o dono autorizou, como foi guardado (a tela inteira e a decisão dele). */
export interface AutorizacaoGuardada {
  em: string;
  por: string;
  versao: number;
  texto: Omit<TelaDaAutorizacao, 'opcionais'> & { opcionais: Array<PermissaoNaTela & { ligada: boolean }>; confirmouOutraEmpresa: boolean | null };
  contaQuePede: ContaQuePede;
  outraEmpresa: boolean;
}

/** Uma permissão como a página de autorização mostra (frase do catálogo e motivo do aplicativo). */
export interface PermissaoNaTela {
  id: string;
  rotulo: string;
  frase: string;
  motivo: string;
  dadoPessoal: boolean;
  semEla: string | null;
}

/** A tela da autorização por clique, montada no servidor: é ela que vira o texto guardado. */
export interface TelaDaAutorizacao {
  versao: number;
  aplicativo: { produto: string; nome: string; selo: string; empresa: string; cnpj: string; detalhes: string; inicio: string };
  titulo: string;
  abertura: string;
  contaQuePede: ContaQuePede & { outraEmpresa: boolean };
  conta: { nome: string; cnpj: string | null };
  necessarias: PermissaoNaTela[];
  opcionais: PermissaoNaTela[];
  jaLigada: null | { desde: string; escopos: Array<{ id: string; rotulo: string }>; novas: string[] };
  /** O pedido traz permissão de gravar (versão 2 do texto). O texto guardado da versão 1 não tem. */
  grava?: boolean;
  naoPode: Array<{ rotulo: string; frase: string }>;
  nota: string;
  rodape: string;
}

type AplicativoNaVolta = { nome: string; inicio: string };

/** `GET /integracoes/autorizacao` — a situação da página e, para decidir, a tela inteira. */
export type RespostaDaAutorizacao =
  | { situacao: 'indisponivel' }
  | { situacao: 'invalido'; aplicativo: AplicativoNaVolta | null }
  | { situacao: 'pausado'; aplicativo: AplicativoNaVolta }
  | { situacao: 'nao_dono'; aplicativo: AplicativoNaVolta; pessoa: { nome: string; papel: string }; dono: string | null }
  | { situacao: 'travada'; aplicativo: AplicativoNaVolta; pessoa: { nome: string; papel: string }; minutos: number }
  | { situacao: 'escolha'; aplicativo: AplicativoNaVolta; pessoa: { nome: string; papel: string }; tela: TelaDaAutorizacao };

export type PeriodoDoOrcamento = 'dia' | 'semana' | 'mes';

/**
 * `GET /orcamento` e `PUT /orcamento` — o orçamento de disparos: os tetos de
 * gasto na Meta e quanto já saiu em cada período. As frases vêm prontas.
 */
export interface OrcamentoDeDisparos {
  /** A moeda em que a Meta cobra a conta. Nulo = a Meta ainda não informou. */
  moeda: string | null;
  /** Em centavos; nulo = sem teto naquele período. */
  tetos: Record<PeriodoDoOrcamento, number | null>;
  /** O texto de cada campo de edição ("50,00"); vazio = sem teto. */
  campos: Record<PeriodoDoOrcamento, string>;
  /** Só os períodos com teto. */
  periodos: Array<{
    periodo: PeriodoDoOrcamento;
    rotulo: string;
    tetoCentavos: number;
    gastoCentavos: number;
    /** 0 a 100, para a barra. */
    percentual: number;
    /** "R$ 12,40 de R$ 50,00". */
    texto: string;
    sinal: 'ok' | 'atencao' | 'cheio';
    /** "Zera amanhã". */
    zera: string;
  }>;
  avisos: string[];
  /** Só o dono muda o orçamento. */
  podeMudar: boolean;
}

/** `POST /campanhas/previa` — quantos podem receber, quantos estão em descanso e em que período pedem. */
export interface PreviaDoPublico {
  total: number;
  descanso: { dias: number; emDescanso: number };
  horario: SugestaoDeHorario;
  /** Com variável de cashback, `total` é só quem tem cashback válido — de quantos do público. */
  cashback?: { doPublico: number } | null;
  /** O custo estimado na Meta, quando o pedido leva a categoria do modelo escolhido. */
  custo?: CustoNaMeta | null;
  /**
   * Com "mandar só para uma parte": quantos o público inteiro tem (sem a
   * parte). `total` já é o da parte. Nulo quando não foi pedida parte.
   */
  publicoInteiro?: number | null;
}

/** `GET /contatos/importacoes` — uma importação e quantos dela ainda podem receber. */
export interface ImportacaoDaBase {
  id: string;
  nome: string;
  formato: string;
  criadoEm: string;
  total: number;
}

/** O período do dia em que o contato mais compra, no fuso da conta. */
export type Periodo = 'cafe' | 'almoco' | 'tarde' | 'noite' | 'madrugada';

/** Um produto da base (`GET /contatos/publicos/produtos`): quantos que podem receber já compraram. */
export interface ProdutoDaBase {
  nome: string;
  total: number;
}

/** `GET /campanhas/horario?listaId=` — em que período a lista pede e a janela sugerida. */
export interface SugestaoDeHorario {
  total: number;
  comHabito: number;
  /** Com menos gente com compra que isso, não há sugestão. */
  minimo: number;
  periodos: { periodo: Periodo; total: number }[];
  sugestao: { periodo: Periodo; percentual: number; inicio: string; fim: string } | null;
}

/** Um público escolhido: `valor` é o bairro, o mês (1 a 12) ou o produto, quando o público pede. */
export interface AlvoDePublico {
  publico: Publico;
  valor?: string | null;
  /** O que a tela mostra: "VIP", "Bairro Tijuca", "Aniversariantes de outubro"… */
  nome: string;
  total: number;
}

export interface ResumoPublicos {
  limites: {
    vipCentavos: number | null;
    ticketBaixoAteCentavos: number | null;
    ticketAltoAcimaCentavos: number | null;
    ativoDias: number;
  };
  comValor: number;
  comCompras: number;
  comNascimento: number;
  publicos: {
    id: Exclude<Publico, 'bairro' | 'aniversario' | 'produto'>;
    nome: string;
    regra: string;
    total: number;
    gastoCentavos: number;
  }[];
  bairros: { bairro: string; total: number }[];
  /** Com as conversas ligadas, "Conversaram na última semana" faz sentido. */
  conversasLigadas?: boolean;
  /** O mês de hoje no fuso da conta (1 a 12). */
  mesAtual: number;
  aniversarios: { mes: number; total: number }[];
}

/** `GET /contatos` */
export interface PaginaDeContatos {
  total: number;
  pagina: number;
  porPagina: number;
  /** A conta tem saldo de cashback lido do Cardápio Web: a coluna aparece. */
  cashbackLido?: boolean;
  itens: Contato[];
}

/** Um público. É o que a campanha vai escolher. */
export interface ListaDeContatos {
  id: string;
  nome: string;
  descricao: string | null;
  total: number;
  criadoEm: string;
  /** Quando a lista é um bloco: a divisão, a posição e quantos blocos a divisão tem. */
  divisaoId: string | null;
  bloco: number | null;
  divisaoNome: string | null;
  blocos: number | null;
  /** Última vez que uma campanha usou esta lista. */
  usadaEm: string | null;
}

/** `GET /contatos/divisoes/opcoes` — os tamanhos liberados pelo limite da Meta. */
export interface OpcoesDeBloco {
  limite: number | null;
  limiteConhecido: boolean;
  maximo: number;
  tamanhos: { valor: number; disponivel: boolean }[];
  sugerido: number;
}

export type OrigemDaDivisao = 'lista' | 'importacao' | 'base' | 'perfil' | 'regiao' | 'publico';
export type OrdemDosBlocos = 'importacao' | 'sorteio' | 'recentes' | 'regiao' | 'valor';

/** `POST /contatos/divisoes` */
export interface PedidoDeDivisao {
  origem: OrigemDaDivisao;
  origemId?: string;
  segmento?: Segmento;
  uf?: string;
  publico?: Publico;
  /** O bairro ou o mês, quando o público pede. */
  publicoValor?: string;
  tamanho: number;
  ordem: OrdemDosBlocos;
  soNuncaReceberam?: boolean;
  nome?: string;
}

/** O que aconteceu com um bloco numa campanha — o que deixa aquecer uma lista fria. */
export interface UsoDoBloco {
  campanhaId: string;
  campanhaNome: string;
  status: string;
  em: string;
  total: number;
  enviadas: number;
  entregues: number;
  lidas: number;
  falhas: number;
  /** Do bloco, quem pediu para sair depois que a campanha começou. */
  sairam: number;
}

export interface BlocoDaDivisao {
  id: string;
  bloco: number;
  nome: string;
  /** Quem ainda pode receber. */
  total: number;
  usos: UsoDoBloco[];
}

/** `GET /contatos/divisoes` */
export interface DivisaoDeBlocos {
  id: string;
  nome: string;
  origem: OrigemDaDivisao;
  origemRotulo: string | null;
  tamanho: number;
  ordem: OrdemDosBlocos;
  soNuncaReceberam: boolean;
  totalContatos: number;
  totalBlocos: number;
  criadaEm: string;
  blocos: BlocoDaDivisao[];
}

/** `GET /contatos/regioes` — contatos por estado e DDD, só quem pode receber. */
export interface RegioesDaBase {
  regioes: { uf: string; estado: string; total: number; ddds: { ddd: string; cidade: string; total: number }[] }[];
  semRegiao: number;
}

/** Uma linha da prévia: já normalizada, ainda não gravada. */
export interface ContatoDaPrevia {
  nome: string;
  telefone: string;
  /** `false` quando este número já está na base. */
  novo: boolean;
  /** `true` quando faltava o código do país e nós acrescentamos. */
  assumiuPais: boolean;
  /** O que a planilha trouxe além de nome e telefone, quando trouxe. */
  email?: string;
  dataNascimento?: string;
  pedidos?: number;
  totalGastoCentavos?: number;
  ultimoPedidoEm?: string;
}

/** `POST /contatos/importacao/arquivo` e `/texto` — nada foi gravado ainda. */
export interface PreviaDaImportacao {
  totalLidos: number;
  validos: number;
  invalidos: number;
  novos: number;
  jaExistem: number;
  /** Quantos tiveram o código do país acrescentado por nós. */
  assumiramPais: number;
  /** Teto do arquivo. */
  limite: number;
  /** Quantos cabem por envio: a tela grava em blocos deste tamanho. */
  porEnvio?: number;
  truncado: boolean;
  /** Colunas extras encontradas: "e-mail", "aniversário", "pedidos", "total gasto", "última compra". */
  extras?: string[];
  contatos: ContatoDaPrevia[];
  formato: 'vcard' | 'csv' | 'xlsx' | 'texto';
  arquivoNome?: string;
}

/** `POST /contatos/importacao` */
export interface ConfirmacaoDaImportacao {
  formato: 'vcard' | 'csv' | 'xlsx' | 'texto';
  arquivoNome?: string;
  listaId?: string;
  /** A empresa declara que estes contatos autorizaram. Sem isso, nada entra. */
  consentimento: boolean;
  evidencia?: string;
  /** Bloco seguinte de um arquivo grande: soma neste registro em vez de criar outro. */
  importacaoId?: string;
  contatos: {
    telefone: string;
    nome?: string;
    email?: string;
    dataNascimento?: string;
    pedidos?: number;
    totalGastoCentavos?: number;
    ultimoPedidoEm?: string;
  }[];
}

// ------------------------------------------------------------------ modelos

export type TipoModelo = 'simples' | 'carrossel';
export type CategoriaModelo = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
export type FormatoCabecalho = 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT';
export type TipoBotao = 'URL' | 'PHONE_NUMBER' | 'QUICK_REPLY' | 'COPY_CODE';

export interface BotaoDoModelo {
  tipo: TipoBotao;
  texto: string;
  url?: string;
  telefone?: string;
}

/** Um cartão do carrossel. */
export interface CartaoDoModelo {
  imagem?: string;
  corpo: string;
  botoes?: BotaoDoModelo[];
}

/** O modelo como o cliente escreve — o corpo de `POST /modelos`. */
export interface DadosModelo {
  /** `simples` ou `carrossel`. Carrossel não tem cabeçalho, rodapé nem oferta. */
  tipo?: TipoModelo;
  cartoes?: CartaoDoModelo[];
  nome: string;
  idioma?: string;
  categoria?: CategoriaModelo;
  cabecalhoFormato?: FormatoCabecalho;
  cabecalhoTexto?: string;
  cabecalhoExemplo?: string;
  cabecalhoMidia?: string;
  corpo: string;
  corpoExemplos?: string[];
  rodape?: string;
  botoes?: BotaoDoModelo[];
  ltoAtivo?: boolean;
  ltoTexto?: string;
  /** Por quantas horas a oferta vale depois de enviada (1 a 720). Ausente = 3. */
  ltoHoras?: number;
}

/** Um problema encontrado pelas regras da Meta, já em português. */
export interface ProblemaNoModelo {
  campo: 'nome' | 'categoria' | 'cabecalho' | 'corpo' | 'rodape' | 'botoes' | 'lto' | 'cartoes';
  mensagem: string;
}

/** `GET /modelos` — o que está gravado aqui, incluindo rascunho. */
export interface ModeloSalvo {
  id: string;
  /** Id na Meta. Preenchido = editar e excluir chegam até ela. */
  metaTemplateId?: string | null;
  /** Quando a Meta aceitou a última edição (ela aceita 1 por dia em aprovado). */
  editadoMetaEm?: string | null;
  tipo: TipoModelo;
  nome: string;
  idioma: string;
  categoria: string;
  /** A categoria que a Meta devolveu, quando reclassificou. */
  categoriaMeta: string | null;
  status: string;
  /** Por que a Meta recusou. Ela diz uma vez só. */
  motivo: string | null;
  corpo: string;
  cabecalhoFormato: FormatoCabecalho | null;
  cabecalhoTexto: string | null;
  cabecalhoExemplo: string | null;
  cabecalhoMidia: string | null;
  corpoExemplos: string[];
  rodape: string | null;
  botoes: BotaoDoModelo[];
  cartoes: CartaoDoModelo[];
  ltoAtivo: boolean;
  ltoTexto: string | null;
  /** Validade da oferta em horas depois do envio; nulo = 3 (o padrão). */
  ltoHoras?: number | null;
  variaveis: number;
  criadoEm: string;
  /** O aplicativo conectado que criou o rascunho (ex.: `liame`); vazio = uma pessoa, na tela. */
  integracaoProduto?: string | null;
}

// --------------------------------------------------------------- segurança

/** Login de quem tem verificação em duas etapas: ainda sem sessão. */
export interface EtapaCodigoLogin {
  etapa: 'codigo';
  metodo: 'email' | 'app';
  emailMascarado: string;
}

/** `POST /auth/convite/cnpj` — o que a Receita disse sobre o CNPJ. */
/** A conversão de uma campanha em vendas (`GET /campanhas/:id/conversao` e a lista). Espelho de `conversao.regras.ts`. */
export interface ResumoDaConversao {
  janelaDias: number;
  entregues: number;
  compradores: number;
  /** Compradores ÷ entregues (0 a 1). */
  conversao: number | null;
  pedidos: number;
  faturamentoCentavos: number;
  ticketMedioCentavos: number | null;
  /** Mediana das horas entre a entrega e o primeiro pedido. */
  horasAtePrimeiroPedido: number | null;
  /** Pedidos da janela que foram para uma campanha mais nova. */
  sobrepostos: number;
  investido: { centavos: number | null; moeda: string | null; motivo: string | null };
  roas: number | null;
  roi: number | null;
  /** A janela ainda conta até este instante. */
  contandoAte: string | null;
}

export interface SituacaoDasVendas {
  cardapioWeb: boolean;
  fontes: Array<'cardapioweb' | 'regem'>;
  atualizadasAte: string | null;
}

export interface DiaDaConversao {
  dia: number;
  pedidos: number;
  faturamentoCentavos: number;
  novosCompradores: number;
  compradoresAcumulados: number;
  pedidosAcumulados: number;
  acumuladoCentavos: number;
  roasAcumulado: number | null;
  roiAcumulado: number | null;
}

/** O cupom e a origem do link da campanha (F4). Espelho de `RastreioDaCampanha` no servidor. */
export interface RastreioDaCampanha {
  /** O cupom que conta: o informado ou, sem ele, o do botão "copiar código". */
  cupom: string | null;
  cupomDoBotao: boolean;
  origem: string | null;
}

/** Os pedidos da janela com o cupom ou o link da campanha (F4). Espelho de `PelaCampanha`. */
export interface PelaCampanha {
  pedidos: number;
  compradores: number;
  faturamentoCentavos: number;
  porCupom: number;
  porOrigem: number;
  tambemEmOutra: number;
  semInformacao: number;
}

/** `GET /campanhas/origens-do-link` — as origens que já apareceram nos pedidos. */
export interface OrigemDoLink {
  origem: string;
  pedidos: number;
  ultimoEm: string;
}

/** Uma campanha nos resultados do período (F6). */
export interface CampanhaDoPeriodo extends ResumoDaConversao {
  id: string;
  nome: string;
  status: string;
  iniciadaEm: string | null;
}

/** `GET /campanhas/resultados` (F6). Espelho de `ResultadosDoPeriodo` no servidor. */
export interface ResultadosDoPeriodo {
  de: string;
  ate: string;
  janelaDias: number;
  vendas: SituacaoDasVendas;
  totais: {
    campanhas: number;
    entregues: number;
    compradores: number;
    pedidos: number;
    faturamentoCentavos: number;
    investidoCentavos: number | null;
    semCusto: number;
    roas: number | null;
    roi: number | null;
  };
  campanhas: CampanhaDoPeriodo[];
  limitado: boolean;
}

/** Quem recebeu × o grupo de controle (F5). Espelho de `ComparacaoComControle` no servidor. */
export interface ComparacaoComControle {
  percentual: number;
  pessoas: number;
  compradores: number;
  pedidos: number;
  faturamentoCentavos: number;
  taxaControle: number | null;
  taxaRecebeu: number | null;
  /** Em pontos percentuais (8,3 = 8,3 pontos). */
  diferencaPontos: number | null;
  compradoresAMais: number | null;
  confianca: 'clara' | 'pode_ser_acaso' | 'sem_entrega';
  grupoPequeno: boolean;
}

export interface ConversaoDaCampanha extends ResumoDaConversao {
  vendas: SituacaoDasVendas;
  curva: DiaDaConversao[];
  rastreio: RastreioDaCampanha & PelaCampanha;
  /** Nulo sem grupo de controle. Ausente numa API anterior. */
  controle?: ComparacaoComControle | null;
}

export interface ConversaoDasCampanhas {
  janelaDias: number;
  vendas: SituacaoDasVendas;
  campanhas: Record<string, ResumoDaConversao>;
}

/** Uma dica do "Antes de disparar": a frase pronta do servidor; `tela` é aonde ela manda (a tela escreve o link). */
export interface DicaAntesDeDisparar {
  chave: string;
  tom: 'atencao' | 'informacao' | 'ok';
  texto: string;
  tela: 'conta' | 'integracoes' | null;
}

/** `GET /campanhas/:id/antes-de-disparar` (plano de conversão, F3). Espelho de `AntesDeDisparar` no servidor. */
export interface AntesDeDisparar {
  /** Quem ainda vai receber. */
  publico: number;
  marketing: boolean;
  /** Receberam marketing de outra campanha nas últimas 24 h, em 3 e em 7 dias. */
  recebeuMarketing: Array<{ dias: number; pessoas: number }>;
  descanso: { dias: number | null; tira: number };
  ritmo: {
    periodoDias: number;
    janelaDias: number;
    pedidos: number;
    porDia: Array<{ dia: number; pedidos: number; acumulado: number }>;
    diaDosOitenta: number | null;
    intervaloDias: number | null;
  } | null;
  vendas: SituacaoDasVendas;
  limiteDaMeta: { periodoDias: number; enviadas: number; seguradas: number; seguradasDoPublico24h: number };
  qualidade: { numero: QualidadeNumero; lidaEm: string | null } | null;
  dicas: DicaAntesDeDisparar[];
}

/** `GET /auth/cadastro` — o cadastro direto (CADASTRO_ABERTO) e a vaga da semana. */
export interface SituacaoDoCadastro {
  aberto: boolean;
  temVaga: boolean;
  proximaVagaEm: string | null;
}

/** Corpo de `POST /auth/cadastro/codigo` (CodigoCadastroDto). */
export interface DadosDoCadastro {
  email: string;
  nome: string;
  nomeEmpresa: string;
  cnpj: string;
}

export interface CnpjDoConvite {
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string | null;
  /** Como a Receita escreve: ATIVA, BAIXADA, SUSPENSA, INAPTA, NULA. */
  situacao: string;
  ativa: boolean;
  /** Já existe conta com este CNPJ. */
  jaCadastrado: boolean;
}

export type DoisFatores = 'nenhum' | 'email' | 'app';

/** `GET /auth/seguranca` */
export interface SituacaoSeguranca {
  doisFatores: DoisFatores;
  emailVerificado: boolean;
  /** O servidor tem a chave do app autenticador configurada. */
  appDisponivel: boolean;
}

// ----------------------------------------------------------------- cobrança

export interface PlanoOferta {
  id: string;
  codigo: string;
  nome: string;
  disparosMes: number;
  precoCentavos: number;
}

export interface CobrancaDoCliente {
  id: string;
  valorCentavos: number;
  /** pendente | aprovada | recusada | cancelada | estornada */
  status: string;
  meio: string | null;
  vencimento: string | null;
  pagoEm: string | null;
  motivo: string | null;
  plano: string | null;
  criadoEm: string;
}

/** `GET /plano` */
export interface SituacaoCobranca {
  /** cortesia | ativa | inadimplente | cancelada */
  status: string;
  gratisAte: string | null;
  cicloInicio: string;
  cicloFim: string;
  inadimplenteDesde: string | null;
  disparosParamEm: string | null;
  bloqueado: boolean;
  /** Ligada ao Regem: não paga e não tem teto do plano. Ausente só numa API mais antiga que a tela. */
  gratisPeloRegem?: boolean;
  carenciaDias: number;
  planoAtual: PlanoOferta | null;
  planoProximoCiclo: PlanoOferta | null;
  mpStatus: string | null;
  checkoutPendente: { url: string; plano: PlanoOferta | null } | null;
  cobrancaDisponivel: boolean;
  /** Renovação cancelada com o mês pago: contratar de novo só a partir desta data. */
  recontratarEm: string | null;
  uso: { disparos: number; teto: number | null };
  planos: PlanoOferta[];
  cobrancas: CobrancaDoCliente[];
}

export type ResultadoContratacao =
  | { modo: 'checkout'; checkoutUrl: string }
  | { modo: 'trocado'; plano: string }
  | { modo: 'agendado'; plano: string; vigenteEm: string }
  | { modo: 'mantido'; plano: string };

// ------------------------------------------------------------ Cardápio Web

/** `GET /integracoes/cardapioweb` — nunca traz a credencial. */
export interface SituacaoCardapioWeb {
  conectado: boolean;
  modo: 'chave' | 'oauth' | null;
  lojaNome: string | null;
  sincronizacao: {
    status: 'parada' | 'rodando' | 'concluida' | 'falhou';
    pagina: number;
    totalPaginas: number | null;
    lidos: number;
    novos: number;
    /** Entraram depois da importação (pelos pedidos e pela leitura das 4h). Ausente numa API anterior. */
    novosDepois?: number;
    bloqueados: number;
    invalidos: number;
    iniciadaEm: string | null;
    concluidaEm: string | null;
    erro: string | null;
    listaId: string | null;
  };
  /**
   * As compras (pedidos) da loja: a carga do histórico e a consulta dos novos.
   * Ausente só numa API mais antiga que a tela (a janela de um deploy).
   */
  pedidos?: {
    status: StatusPedidosCardapioWeb;
    /** Carga do histórico: quanto do período já foi (0 a 100). */
    progresso: number;
    cargaDe: string | null;
    cargaAte: string | null;
    lidos: number;
    ignorados: number;
    ultimaConsulta: string | null;
    /** Com a busca em andamento, é um soluço que se resolve sozinho; parada, é o motivo. */
    erro: string | null;
    /** O que já está guardado. */
    compras: number;
    clientes: number;
    primeira: string | null;
    ultima: string | null;
  };
  /**
   * O cashback dos clientes e a leitura diária (4h, no fuso da conta).
   * Ausente só numa API mais antiga que a tela (a janela de um deploy).
   */
  saldos?: {
    comCashback: number;
    /** Vence de hoje até daqui a 7 dias. */
    vencendo: number;
    /** Soma do cashback que vale hoje. */
    totalCentavos: number;
    lendo: boolean;
    ultimaLeitura: string | null;
    proximaLeitura: string | null;
    erro: string | null;
  };
}

export type StatusPedidosCardapioWeb = 'parado' | 'carga' | 'em_dia' | 'falhou';
export type PedidosCardapioWeb = NonNullable<SituacaoCardapioWeb['pedidos']>;

/** A leitura dos clientes ou das vendas do Regem: parada, completa (carga), em dia ou parada por falha. */
export type StatusRegem = 'parado' | 'carga' | 'em_dia' | 'falhou';

/**
 * A conta ligada à empresa no Regem (`GET /integracoes/regem`). Quem liga é a
 * equipe do Regemcast, pelo console: a loja não copia nada.
 */
export interface SituacaoRegem {
  ligado: boolean;
  empresaNome: string | null;
  lojas: { id: string; nome: string }[];
  ligadaEm: string | null;
  /** Como a conexão nasceu: `chave` (a nossa equipe ligou) ou `clique` (o presidente autorizou no Regem). */
  origem?: 'chave' | 'clique' | null;
  /** No clique, quem conectou aqui. */
  ligadaPor?: string | null;
  /** O "Conectar pelo Regem" está ligado no servidor. */
  cliqueDisponivel?: boolean;
  /** O aviso de campanha esperando aprovação ao Mister, do Regem. Só vem com ele ligado no servidor e a conexão pelo clique. */
  avisosAoMister?: 'ligados' | 'sem_permissao' | 'parados';
  /** O Regem já entrega os clientes e as vendas da 99 para esta conta. */
  escopo99: boolean;
  /** O dono autorizou usar os clientes da 99, sob a responsabilidade da empresa. */
  incluir99: boolean;
  autorizacao99Em: string | null;
  /** O texto que o dono aceita para autorizar a 99 — o mesmo que fica gravado. */
  textoAutorizacao99: string;
  consentimentoEm: string | null;
  listaId: string | null;
  /** A loja também liga o Cardápio Web direto: as vendas dele que vêm pelo Regem ficam de fora. */
  cardapioWebDireto: boolean;
  /** Desligou a integração, a gratuidade acaba: sem plano pago, os disparos param depois destes dias. */
  carenciaDias?: number;
  clientes: {
    status: StatusRegem;
    lidos: number;
    novos: number;
    bloqueados: number;
    ignorados: number;
    invalidos: number;
    removidos: number;
    ultimaConsulta: string | null;
    erro: string | null;
  };
  pedidos: {
    status: StatusRegem;
    lidos: number;
    gravados: number;
    ignorados: number;
    ultimaConsulta: string | null;
    erro: string | null;
    /** O que já está guardado. */
    compras: number;
    clientes: number;
    primeira: string | null;
    ultima: string | null;
  };
}

/** O DMS Graph (o produto da DMS, não a Graph API da Meta) para esta conta. */
export interface SituacaoDmsGraph {
  /** A distribuição ligou o Graph para esta conta. Falso: a tela não mostra nada. */
  disponivel: boolean;
  podeLigar: boolean;
  contaTemCnpj: boolean;
  ligacao: null | { contaNome: string | null; desde: string; por: string | null; permissoes: string[]; ultimoUso: string | null };
  desligadaPeloGraphEm: string | null;
}

export type ProporcaoDoVideo = '16:9' | '9:16' | '1:1';

export type AjusteDeVideo =
  | { id: string; situacao: 'processando' }
  | { id: string; situacao: 'pronto'; referencia: string; bytes: number; largura: number | null; altura: number | null; duracaoMs: number | null }
  | { id: string; situacao: 'erro'; frase: string; podeRepetir: boolean };
