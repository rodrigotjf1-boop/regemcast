import { resolve } from 'node:path';

// Regra pura, sem efeito colateral nem import de configuração: a conferência dos endereços de volta da autorização.
import { enderecoDeVoltaInvalido } from '../modules/integracao/autorizacao.regras';

/**
 * Leitura e validação das variáveis de ambiente, uma vez, no boot.
 *
 * Fail-fast de propósito: um segredo ausente derruba o processo no start, em
 * vez de virar um 500 obscuro no primeiro request. No Regem, `WA_CLOUD_TOKEN`
 * vazio vira `BadRequestException` — ou seja, o cliente recebe "sua requisição
 * está errada" quando o problema é de configuração nossa.
 */

/**
 * Carrega `backend/.env` em desenvolvimento.
 *
 * Este arquivo é lido no import, antes de o Nest existir, então `ConfigModule`
 * não serve aqui — quando ele inicializaria, `env` já teria estourado.
 *
 * Só fora de produção, de propósito: em produção as variáveis vêm do EasyPanel
 * e `process.loadEnvFile` SOBRESCREVE o que já está em `process.env`. Um `.env`
 * esquecido dentro da imagem passaria por cima da configuração real do
 * servidor — falha silenciosa e difícil de enxergar. (O `.dockerignore` já
 * impede isso; esta guarda é a segunda tranca.)
 */
if (process.env.NODE_ENV !== 'production') {
  // Caminho relativo ao arquivo compilado (dist/config/env.js) e ao fonte
  // (src/config/env.ts): os dois estão dois níveis abaixo de backend/.
  const caminho = resolve(__dirname, '..', '..', '.env');
  try {
    process.loadEnvFile(caminho);
  } catch {
    // Sem .env: seguimos com o que estiver no ambiente. Se faltar algo
    // obrigatório, o erro logo abaixo diz exatamente qual variável é.
  }
}

/** Lê um PEM que pode vir em texto puro ou em base64. */
function pemOpcional(nome: string): string {
  const bruto = (process.env[nome] ?? '').trim();
  if (!bruto) return '';
  if (bruto.includes('-----BEGIN')) return bruto;
  try {
    const decodificado = Buffer.from(bruto, 'base64').toString('utf8');
    if (decodificado.includes('-----BEGIN')) return decodificado;
  } catch {
    // cai no erro abaixo
  }
  throw new Error(
    `Variável ${nome} não parece um certificado: esperava PEM (-----BEGIN ...) ` +
      'ou o mesmo PEM em base64.',
  );
}

function obrigatoria(nome: string): string {
  const v = process.env[nome];
  if (!v || !v.trim()) {
    throw new Error(
      `Variável de ambiente ${nome} não está definida. Veja backend/.env.example.`,
    );
  }
  return v.trim();
}

function opcional(nome: string, padrao = ''): string {
  return (process.env[nome] ?? padrao).trim();
}

function numero(nome: string, padrao: number): number {
  const bruto = process.env[nome];
  if (!bruto) return padrao;
  const n = Number(bruto);
  if (!Number.isFinite(n)) {
    throw new Error(`Variável ${nome} precisa ser um número (recebi "${bruto}").`);
  }
  return n;
}

function booleana(nome: string, padrao = false): boolean {
  const bruto = (process.env[nome] ?? '').trim().toLowerCase();
  if (!bruto) return padrao;
  return bruto === 'true' || bruto === '1' || bruto === 'sim';
}

const producao = opcional('NODE_ENV') === 'production';

/**
 * URL NOSSA que vai dentro de link enviado ao cliente (convite, rastreio de
 * clique). Em dev tem padrão; em produção é obrigatória E precisa ser https.
 *
 * O padrão silencioso é pior que a falta: um deploy sem a variável não quebra,
 * ele manda o cliente para `http://localhost:3011` — e o erro só aparece do
 * outro lado, no cliente que clicou e não chegou a lugar nenhum. Exigir https
 * é o mesmo cuidado: link http em e-mail e em template da Meta vira aviso de
 * "site não seguro" e ainda trafega o token do convite em claro.
 */
function urlPublica(nome: string, padraoDev: string): string {
  if (!producao) return opcional(nome, padraoDev);
  const valor = obrigatoria(nome);
  if (!/^https:\/\/\S+$/.test(valor)) {
    throw new Error(
      `Variável de ambiente ${nome} precisa começar com https:// em produção ` +
        `(recebi "${valor}"). Veja backend/.env.example.`,
    );
  }
  return valor;
}

/**
 * Piso de tamanho do token do console de distribuição. Espelha
 * TAMANHO_MINIMO_DIST_TOKEN do DistTokenGuard de propósito: lá a checagem é por
 * request (o guard relê process.env para permitir rotação sem redeploy), aqui é
 * no boot — token curto não pode ficar escondido até alguém abrir o console.
 * O valor nunca aparece em log nem em mensagem de erro.
 */
const DIST_TOKEN_MINIMO = 24;

function distToken(): string {
  const valor = opcional('DIST_TOKEN');
  if (valor && producao && valor.length < DIST_TOKEN_MINIMO) {
    throw new Error(
      `Variável de ambiente DIST_TOKEN tem menos de ${DIST_TOKEN_MINIMO} caracteres ` +
        'e protege os dados de TODAS as contas. Gere outra com: openssl rand -hex 32.',
    );
  }
  return valor;
}

/**
 * O DMS ID (Hub DMS, F2, etapa A2): a porta MCP aceita, ao lado do `rct_it_`,
 * o token do DMS ID com o segredo da ligação (cabeçalho `DMS-Ligacao`).
 * Nasce DESLIGADO: quem liga em produção é o dono, quando o Liame estiver
 * pronto para a via nova. Ligado, as outras três são obrigatórias, e o boot cai
 * dizendo qual falta ou está errada — nunca um 401 misterioso depois.
 */
function dmsId(): { ligado: boolean; emissor: string; recurso: string; aplicativos: Record<string, string> } {
  const ligado = booleana('DMS_ID_LIGADO', false);
  const emissor = opcional('DMS_ID_EMISSOR');
  const recurso = opcional('DMS_ID_RECURSO');
  const brutoAplicativos = opcional('DMS_ID_APLICATIVOS');
  let aplicativos: Record<string, string> = {};
  if (brutoAplicativos) {
    let lido: unknown;
    try {
      lido = JSON.parse(brutoAplicativos);
    } catch {
      throw new Error('Variável DMS_ID_APLICATIVOS precisa ser um JSON, como {"liame":"<client_id do Liame no DMS ID>"}.');
    }
    const valido =
      lido !== null &&
      typeof lido === 'object' &&
      !Array.isArray(lido) &&
      Object.entries(lido).every(([produto, id]) => /^[a-z][a-z0-9_-]{1,39}$/.test(produto) && typeof id === 'string' && id.trim().length > 0);
    if (!valido) {
      throw new Error('Variável DMS_ID_APLICATIVOS precisa mapear produto → client_id, como {"liame":"<client_id do Liame no DMS ID>"}.');
    }
    aplicativos = Object.fromEntries(Object.entries(lido as Record<string, string>).map(([p, id]) => [p, id.trim()]));
  }
  if (ligado) {
    for (const [nome, valor] of [['DMS_ID_EMISSOR', emissor], ['DMS_ID_RECURSO', recurso]] as const) {
      if (!valor) throw new Error(`DMS_ID_LIGADO está ligado e falta ${nome}. Veja docs/deploy.md.`);
      if (!/^https?:\/\/\S+$/.test(valor) || (producao && !valor.startsWith('https://'))) {
        throw new Error(`Variável ${nome} precisa ser um endereço https:// (recebi "${valor}"). Veja docs/deploy.md.`);
      }
    }
    // Os metadados do recurso (RFC 9728) saem em `/.well-known/oauth-protected-resource/api/v1/mcp`: o recurso
    // precisa ser a própria porta, senão o cliente MCP procura os metadados num endereço que não existe.
    if (new URL(recurso).pathname.replace(/\/+$/, '') !== '/api/v1/mcp') {
      throw new Error(`Variável DMS_ID_RECURSO precisa ser o endereço da porta MCP, terminando em /api/v1/mcp (recebi "${recurso}").`);
    }
    if (!Object.keys(aplicativos).length) throw new Error('DMS_ID_LIGADO está ligado e falta DMS_ID_APLICATIVOS. Veja docs/deploy.md.');
  }
  return { ligado, emissor: emissor.replace(/\/+$/, ''), recurso: recurso.replace(/\/+$/, ''), aplicativos };
}

/**
 * A autorização por clique (Hub DMS, F2, etapa B1): o dono da conta liga um
 * aplicativo do DMS ID na página `/integracoes/autorizar`, com a senha, sem
 * token emitido pela distribuição. Nasce DESLIGADA: quem liga em produção é o
 * dono, depois da comparação das duas vias (até 01/11/2026). Ligada, exige o
 * DMS ID ligado e a razão social e o CNPJ da DMS (a tela mostra a empresa dona
 * do aplicativo; o repositório é público e não guarda esses dados), e o boot cai
 * dizendo o que falta. `AUTORIZACAO_ENDERECOS_DE_VOLTA` troca a lista de
 * endereços de volta de um aplicativo (JSON produto → lista), para teste.
 */
function autorizacao(): { ligada: boolean; empresa: string; cnpj: string; enderecosDeVolta: Record<string, string[]> } {
  const ligada = booleana('AUTORIZACAO_POR_CLIQUE', false);
  const empresa = opcional('AUTORIZACAO_DMS_RAZAO_SOCIAL');
  const cnpj = opcional('AUTORIZACAO_DMS_CNPJ').replace(/\D/g, '');
  const bruto = opcional('AUTORIZACAO_ENDERECOS_DE_VOLTA');
  let enderecosDeVolta: Record<string, string[]> = {};
  if (bruto) {
    let lido: unknown;
    try {
      lido = JSON.parse(bruto);
    } catch {
      throw new Error('Variável AUTORIZACAO_ENDERECOS_DE_VOLTA precisa ser um JSON, como {"liame":["https://…/v1/oauth/callback"]}.');
    }
    const valido =
      lido !== null &&
      typeof lido === 'object' &&
      !Array.isArray(lido) &&
      Object.entries(lido).every(
        ([produto, lista]) => /^[a-z][a-z0-9_-]{1,39}$/.test(produto) && Array.isArray(lista) && lista.length > 0 && lista.every((e) => typeof e === 'string'),
      );
    if (!valido) throw new Error('Variável AUTORIZACAO_ENDERECOS_DE_VOLTA precisa mapear produto → lista de endereços, como {"liame":["https://…"]}.');
    enderecosDeVolta = Object.fromEntries(Object.entries(lido as Record<string, string[]>).map(([p, lista]) => [p, lista.map((e) => e.trim())]));
    for (const lista of Object.values(enderecosDeVolta)) {
      for (const endereco of lista) {
        const problema = enderecoDeVoltaInvalido(endereco, producao);
        if (problema) throw new Error(`Variável AUTORIZACAO_ENDERECOS_DE_VOLTA: ${problema}`);
      }
    }
  }
  if (ligada) {
    if (!booleana('DMS_ID_LIGADO', false)) {
      throw new Error('AUTORIZACAO_POR_CLIQUE está ligada e o DMS_ID_LIGADO não: a autorização entrega uma ligação do DMS ID. Veja docs/deploy.md.');
    }
    if (empresa.length < 2 || empresa.length > 200) {
      throw new Error('AUTORIZACAO_POR_CLIQUE está ligada e falta AUTORIZACAO_DMS_RAZAO_SOCIAL (a razão social da DMS). Veja docs/deploy.md.');
    }
    if (!/^\d{14}$/.test(cnpj)) {
      throw new Error('AUTORIZACAO_POR_CLIQUE está ligada e falta AUTORIZACAO_DMS_CNPJ (o CNPJ da DMS, 14 dígitos). Veja docs/deploy.md.');
    }
  }
  return { ligada, empresa, cnpj, enderecosDeVolta };
}

/**
 * As bases de aviso de teste (`AVISO_BASES`, JSON produto → lista de bases em https). Vazia: valem as do código.
 */
function avisoAQuemPediu(): { bases: Record<string, string[]> } {
  const bruto = opcional('AVISO_BASES');
  if (!bruto) return { bases: {} };
  let lido: unknown;
  try {
    lido = JSON.parse(bruto);
  } catch {
    throw new Error('Variável AVISO_BASES precisa ser um JSON, como {"liame":["https://…/v1/inbox/regemcast/"]}.');
  }
  const valido =
    lido !== null &&
    typeof lido === 'object' &&
    !Array.isArray(lido) &&
    Object.entries(lido).every(
      ([produto, lista]) =>
        /^[a-z][a-z0-9_-]{1,39}$/.test(produto) &&
        Array.isArray(lista) &&
        lista.length > 0 &&
        lista.every((e) => typeof e === 'string' && /^https:\/\/[^\s]+\/$/.test(e.trim())),
    );
  if (!valido) throw new Error('Variável AVISO_BASES precisa mapear produto → lista de bases https terminadas em "/", como {"liame":["https://…/"]}.');
  return { bases: Object.fromEntries(Object.entries(lido as Record<string, string[]>).map(([p, lista]) => [p, lista.map((e) => e.trim())])) };
}

/**
 * O hub da DMS (Hub DMS, F2, etapa 2 da A4): a porta MCP manda ao hub o registro de cada chamada (quem chamou, o quê,
 * o resultado e a duração; nunca o conteúdo) e os erros da API, e consulta a lista de parada. Nasce DESLIGADO: quem
 * liga em produção é o dono, depois de o hub estar no ar e de o aplicativo do RegemCast existir no DMS ID. Ligado, o
 * resto é obrigatório e o boot cai dizendo o que falta.
 *
 * `ACEITAR_INTEGRACOES` é a chave própria do Padrão (§10): em `false`, a porta recusa toda chamada de integração, com
 * ou sem o hub — vale mesmo se o hub estiver fora do ar ou comprometido. Padrão: aceitar.
 */
function hub(): { ligado: boolean; url: string; recurso: string; emissor: string; aplicativo: string; segredo: string; aceitaIntegracoes: boolean } {
  const ligado = booleana('HUB_LIGADO', false);
  const aceitaIntegracoes = booleana('ACEITAR_INTEGRACOES', true);
  const url = opcional('HUB_URL').replace(/\/+$/, '');
  const recurso = opcional('HUB_RECURSO').replace(/\/+$/, '');
  const emissor = opcional('DMS_ID_EMISSOR').replace(/\/+$/, '');
  const aplicativo = opcional('HUB_APLICATIVO');
  const segredo = opcional('HUB_SEGREDO');
  if (ligado) {
    for (const [nome, valor] of [['HUB_URL', url], ['HUB_RECURSO', recurso], ['DMS_ID_EMISSOR', emissor]] as const) {
      if (!valor) throw new Error(`HUB_LIGADO está ligado e falta ${nome}. Veja docs/deploy.md.`);
      if (!/^https?:\/\/\S+$/.test(valor) || (producao && !valor.startsWith('https://'))) {
        throw new Error(`Variável ${nome} precisa ser um endereço https:// (recebi "${valor}"). Veja docs/deploy.md.`);
      }
    }
    if (!aplicativo) throw new Error('HUB_LIGADO está ligado e falta HUB_APLICATIVO (o client_id do RegemCast no DMS ID). Veja docs/deploy.md.');
    // o segredo nunca aparece na mensagem
    if (segredo.length < 16) throw new Error('HUB_LIGADO está ligado e HUB_SEGREDO falta ou está curto (o segredo do aplicativo do RegemCast no DMS ID). Veja docs/deploy.md.');
  }
  return { ligado, url, recurso, emissor, aplicativo, segredo, aceitaIntegracoes };
}

export const env = {
  producao,
  porta: numero('PORT', 3010),

  banco: {
    url: obrigatoria('DATABASE_URL'),
    /**
     * Em produção o certificado é verificado de verdade. `rejectUnauthorized:
     * false` é o padrão silencioso de muita biblioteca e transforma TLS em
     * teatro — quem está no meio do caminho lê tudo.
     */
    ssl: opcional('DATABASE_SSL', producao ? 'require' : 'disable'),
    poolMax: numero('DATABASE_POOL_MAX', 10),
    /**
     * CA para validar o certificado do banco. Aceita o PEM inteiro ou o PEM em
     * base64 — variável multi-linha é problema em painel de deploy. Vazio faz
     * o modo de DATABASE_SSL decidir.
     */
    caCert: pemOpcional('DATABASE_CA_CERT'),
  },

  redis: {
    url: opcional('REDIS_URL', 'redis://localhost:6379'),
  },

  sessao: {
    segredo: obrigatoria('JWT_SECRET'),
    ttlHoras: numero('JWT_TTL_HORAS', 12),
    cookieNome: opcional('COOKIE_NOME', 'regemcast_sess'),
    cookieDominio: opcional('COOKIE_DOMINIO'),
    /**
     * Validade da sessão do APLICATIVO, em dias.
     *
     * Bem maior que as 12 horas da web, e de propósito: no navegador a pessoa
     * volta e digita a senha; no celular, exigir senha a cada meio dia faria o
     * app ser desinstalado. O que segura o risco é outra coisa — o token fica
     * no cofre do sistema, a tela pede biometria para reabrir, e trocar a senha
     * ou suspender o acesso derruba a sessão na hora (token_versao).
     */
    ttlAppDias: numero('JWT_TTL_APP_DIAS', 30),
  },

  rede: {
    /** Base do link de convite que o cliente recebe por e-mail. */
    appUrl: urlPublica('APP_URL', 'http://localhost:3011'),
    apiUrl: opcional('API_URL', 'http://localhost:3010'),
    /** Em produção é obrigatório: sem lista, CORS com credenciais vira buraco. */
    corsOrigin: producao
      ? obrigatoria('CORS_ORIGIN').split(',').map((s) => s.trim()).filter(Boolean)
      : opcional('CORS_ORIGIN', 'http://localhost:3011').split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: numero('TRUST_PROXY', 1),
    trustCloudflare: booleana('TRUST_CLOUDFLARE', false),
    swagger: booleana('SWAGGER_ENABLED', !producao),
  },

  meta: {
    appId: opcional('META_APP_ID'),
    appSecret: opcional('META_APP_SECRET'),
    verifyToken: opcional('META_VERIFY_TOKEN'),
    configId: opcional('META_CONFIG_ID'),
    graphVersao: opcional('META_GRAPH_VERSAO', 'v25.0'),
    tokenChave: opcional('META_TOKEN_CHAVE'),
  },

  /**
   * ATENÇÃO: esta base fica CONGELADA dentro de cada template aprovado pela
   * Meta. Trocar depois obriga a recriar e reaprovar todos os modelos, com
   * nome novo — foi o que aconteceu no Regem, onde o domínio da API vive
   * dentro dos templates já aprovados.
   *
   * Por isso ela é obrigatória e https em produção, como a APP_URL: um deploy
   * sem a variável não congelaria "o domínio errado", congelaria `localhost`
   * dentro de templates que só se conserta recriando tudo.
   */
  rastreioBase: urlPublica('RASTREIO_BASE_URL', 'http://localhost:3010/r'),

  /**
   * Console de distribuição (Regem), não do cliente. Opcional: sem ela as rotas
   * do console respondem 503 (DistTokenGuard é fail-closed). Aparece aqui para
   * o boot recusar um token curto demais — o guard, que lê process.env a cada
   * request, continua sendo quem autoriza.
   */
  distribuicao: {
    token: distToken(),
    /**
     * Cifra o segredo do código de duas etapas dos operadores. Chave PRÓPRIA de
     * propósito — reusar a dos tokens da Meta faria um vazamento dela expor os
     * tokens de todos os clientes E os códigos dos operadores de uma vez. Sem
     * ela, o cadastro de duas etapas recusa em vez de cair na outra chave.
     */
    totpChave: opcional('DIST_TOTP_CHAVE'),
    cookieNome: opcional('DIST_COOKIE_NOME', 'regemcast_dist'),
    /** Sessão de operador é curta: é acesso a todas as contas. */
    ttlHoras: numero('DIST_TTL_HORAS', 8),
  },

  /**
   * Envio de e-mail (códigos de verificação e convites), pelo Resend.
   *
   * Sem a chave, fora de produção o e-mail vai para o LOG (dá para testar o
   * fluxo inteiro na máquina); em produção o envio recusa com 503 dizendo qual
   * variável falta — nunca finge que mandou.
   */
  email: {
    resendChave: opcional('RESEND_API_KEY'),
    remetente: opcional('EMAIL_REMETENTE', 'RegemCast <nao-responda@dmstecnologias.com>'),
  },

  /**
   * Cifra o segredo do app autenticador dos CLIENTES. Chave própria, separada
   * da dos operadores (DIST_TOTP_CHAVE) e da dos tokens da Meta: um vazamento
   * de uma não abre as outras.
   */
  seguranca: {
    totpChave: opcional('CONTA_TOTP_CHAVE'),
  },

  /**
   * Quantos clientes novos a Meta deixa conectar por janela de 7 dias. É 10 até
   * a Access Verification sair; depois, 200. Variável para subir sem deploy de
   * código.
   */
  /**
   * Integrações com sistemas do cliente (hoje: Cardápio Web).
   *
   * `INTEGRACOES_CHAVE` cifra as credenciais que o cliente conecta (a chave da
   * loja, os tokens OAuth). Chave própria, 32 bytes em base64, separada da dos
   * tokens da Meta: vazar uma não abre a outra. Sem ela, conectar responde 503
   * dizendo o que falta — nunca grava credencial em claro.
   */
  integracoes: {
    chave: opcional('INTEGRACOES_CHAVE'),
    cardapiowebUrl: opcional('CARDAPIOWEB_API_URL', 'https://integracao.cardapioweb.com'),
    /** A API de integração do Regem, com o prefixo (`…/api/v1`). O teste local aponta para um Regem simulado. */
    regemUrl: opcional('REGEM_API_URL', 'https://api.dmsregem.com/api/v1'),
  },

  /** O DMS ID do Hub DMS na porta MCP (ver `dmsId()` acima e `docs/mcp.md`). Desligado por padrão. */
  dmsId: dmsId(),

  /** A autorização por clique do Hub DMS (ver `autorizacao()` acima e `docs/mcp.md`). Desligada por padrão. */
  autorizacao: autorizacao(),

  /** O hub da DMS: registro, erros e lista de parada (ver `hub()` acima e `docs/mcp.md`). Desligado por padrão. */
  hub: hub(),

  /**
   * A aprovação de disparos do Hub DMS (F5 parte B; `docs/aprovacao-de-disparos.md`). O pedido de aprovação existe
   * desde sempre (`campanha_disparo_pedir`); `DISPARO_SO_COM_APROVACAO=true` fecha o caminho direto: o
   * `campanha_disparar` da porta recusa, e o botão Disparar da tela recusa o rascunho que outro produto montou (ele sai
   * pelo pedido). Desligada por padrão: o dono liga depois que o Liame passar a pedir.
   */
  aprovacao: {
    soComAprovacao: booleana('DISPARO_SO_COM_APROVACAO', false),
    /**
     * Hub DMS F5 parte E (decisão F5-8; `integracao/escrita-pela-ligacao.ts`): o token antigo (`rct_it_`) do Liame perde
     * a escrita (rascunhos e disparo); ela fica só pela ligação do clique. Desligada: o dono liga depois que o Liame
     * pedir um disparo de teste pela ligação.
     */
    escritaSoPelaLigacao: booleana('LIAME_ESCRITA_SO_PELA_LIGACAO', false),
  },

  /**
   * O aviso assinado a quem pediu (F5 parte B, PR 3; `aviso/aviso.regras.ts`). As bases de cada produto são as do
   * código; `AVISO_BASES` (JSON produto → lista) troca a de um produto, só para teste e desenvolvimento.
   */
  aviso: avisoAQuemPediu(),

  /**
   * Push do app Android, pelo Firebase Cloud Messaging.
   *
   * O JSON da conta de serviço do projeto Firebase, em texto ou base64. Sem
   * ele o push fica desligado: os avisos simplesmente não saem e nada mais
   * muda — campanha, webhook e cobrança seguem iguais.
   */
  push: {
    contaServico: opcional('FIREBASE_CONTA_SERVICO'),
  },

  /**
   * Mercado Pago (conta da SISTER TECNOLOGIA): assinaturas dos clientes.
   *
   * Sem o token, contratar um plano responde 503 dizendo o que falta — nunca
   * cria assinatura pela metade. Sem o segredo do webhook, os avisos são
   * gravados e NUNCA processados: aviso sem assinatura conferida não ativa
   * plano de ninguém.
   */
  mercadoPago: {
    accessToken: opcional('MP_ACCESS_TOKEN'),
    webhookSegredo: opcional('MP_WEBHOOK_SEGREDO'),
    /** Dias depois do vencimento sem pagamento até os disparos pararem. */
    carenciaDias: numero('CARENCIA_DIAS', 5),
  },

  listaEspera: {
    tetoSemana: numero('TETO_CLIENTES_NOVOS_7D', 10),
    /**
     * Cadastro direto no site, sem convite (`/cadastro`). Nasce desligado: o dono
     * liga no EasyPanel. O teto da semana continua valendo — sem vaga, a tela
     * manda para a lista de espera.
     */
    cadastroAberto: booleana('CADASTRO_ABERTO'),
    /** Para onde vai o aviso de pedido de acesso e de conta nova. Vazio: nenhum aviso. */
    avisoEmail: opcional('AVISO_DISTRIBUICAO_EMAIL'),
  },

  storage: {
    url: opcional('SUPABASE_URL'),
    chave: opcional('SUPABASE_SERVICE_KEY'),
    bucket: opcional('SUPABASE_BUCKET', 'regemcast-midia'),
  },
} as const;

export type Env = typeof env;
