/**
 * Os e-mails que o RegemCast manda.
 *
 * HTML com estilo em linha e tabela: é o único formato que Gmail, Outlook e o
 * app de e-mail do celular mostram igual. Classe CSS e flex somem no Outlook.
 *
 * Sempre com versão em texto puro ao lado — é ela que aparece na prévia da
 * caixa de entrada e em quem lê e-mail sem HTML.
 *
 * O código aparece grande, sozinho e com espaço: quem lê no celular copia o
 * número, não a frase.
 */
import type { EmailParaEnviar } from './email.service';

const AMEIXA = '#231632';
const LIMA = '#A3E635';
const SUAVE = '#6A5F76';

function escapar(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const RODAPE_DE_CODIGO = 'Você recebeu este e-mail porque ele foi usado no RegemCast. Se não foi você, ignore — nada muda sem o código.';

function moldura(titulo: string, corpo: string, rodape = RODAPE_DE_CODIGO): string {
  return `<!doctype html>
<html lang="pt-BR"><body style="margin:0;padding:0;background:#F8F5F2;font-family:Arial,Helvetica,sans-serif;color:${AMEIXA}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F8F5F2;padding:32px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #E5DFE8">
<tr><td style="background:${AMEIXA};padding:20px 28px">
<span style="display:inline-block;background:${LIMA};color:${AMEIXA};font-weight:bold;border-radius:8px;padding:4px 10px;font-size:14px">RegemCast</span>
</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 12px;font-size:20px;color:${AMEIXA}">${escapar(titulo)}</h1>
${corpo}
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #E5DFE8;font-size:12px;color:${SUAVE}">
${escapar(rodape)}
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}

const FINALIDADE: Record<string, { assunto: string; titulo: string; frase: string }> = {
  convite: {
    assunto: 'Seu código para criar a conta no RegemCast',
    titulo: 'Confirme o seu e-mail',
    frase: 'Use este código para confirmar o e-mail e criar a sua conta no RegemCast.',
  },
  login: {
    assunto: 'Seu código de acesso ao RegemCast',
    titulo: 'Código de acesso',
    frase: 'Alguém entrou com a sua senha no RegemCast. Se foi você, use este código para concluir.',
  },
  recuperar_senha: {
    assunto: 'Seu código para criar uma senha nova no RegemCast',
    titulo: 'Criar uma senha nova',
    frase: 'Alguém pediu para criar uma senha nova para este e-mail no RegemCast. Se foi você, use este código.',
  },
  ativar_email: {
    assunto: 'Confirme a verificação em duas etapas no RegemCast',
    titulo: 'Ative a verificação por e-mail',
    frase: 'Use este código para ativar a verificação em duas etapas por e-mail na sua conta.',
  },
};

export function emailDeCodigo(
  para: string,
  finalidade: 'convite' | 'login' | 'ativar_email' | 'recuperar_senha',
  codigo: string,
  minutos: number,
): EmailParaEnviar {
  const f = FINALIDADE[finalidade];
  const espacado = `${codigo.slice(0, 3)} ${codigo.slice(3)}`;
  const aviso =
    finalidade === 'login'
      ? 'Se não foi você, troque a sua senha agora: alguém sabe qual é.'
      : finalidade === 'recuperar_senha'
        ? 'Se não foi você, ignore este e-mail: a sua senha continua a mesma. Nunca passe este código a ninguém.'
      : 'Não compartilhe este código com ninguém. A equipe do RegemCast nunca pede o código.';

  return {
    para,
    assunto: f.assunto,
    texto: `${f.frase}\n\nCódigo: ${espacado}\n\nVale por ${minutos} minutos.\n${aviso}`,
    html: moldura(
      f.titulo,
      `<p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:${SUAVE}">${escapar(f.frase)}</p>
<p style="margin:0 0 20px;text-align:center"><span style="display:inline-block;background:#F3EFEB;border-radius:12px;padding:14px 22px;font-size:32px;letter-spacing:8px;font-weight:bold;font-family:'Courier New',monospace;color:${AMEIXA}">${escapar(espacado)}</span></p>
<p style="margin:0 0 8px;font-size:14px;color:${SUAVE}">Vale por ${minutos} minutos.</p>
<p style="margin:0;font-size:14px;color:${SUAVE}">${escapar(aviso)}</p>`,
    ),
  };
}

export function emailDeConvite(para: string, nome: string, link: string, expiraEm: Date): EmailParaEnviar {
  const data = expiraEm.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const primeiroNome = nome.trim().split(/\s+/)[0] || nome;

  return {
    para,
    assunto: 'Sua vaga no RegemCast foi liberada',
    texto:
      `Olá, ${primeiroNome}!\n\nSua vaga no RegemCast foi liberada. Crie a sua conta pelo link abaixo:\n${link}\n\n` +
      `O convite vale até ${data}. Tenha em mãos o CNPJ da empresa — ele precisa estar ativo na Receita.`,
    html: moldura(
      'Sua vaga foi liberada',
      `<p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:${SUAVE}">Olá, ${escapar(primeiroNome)}! Chegou a sua vez na lista de espera do RegemCast.</p>
<p style="margin:0 0 24px;text-align:center"><a href="${escapar(link)}" style="display:inline-block;background:${LIMA};color:${AMEIXA};font-weight:bold;text-decoration:none;border-radius:12px;padding:14px 28px;font-size:16px">Criar minha conta</a></p>
<p style="margin:0 0 8px;font-size:14px;color:${SUAVE}">O convite vale até <strong style="color:${AMEIXA}">${escapar(data)}</strong>.</p>
<p style="margin:0 0 16px;font-size:14px;color:${SUAVE}">Tenha em mãos o CNPJ da empresa — ele precisa estar ativo na Receita. Vamos confirmar o seu e-mail com um código.</p>
<p style="margin:0;font-size:12px;color:${SUAVE};word-break:break-all">Se o botão não abrir, copie este endereço: ${escapar(link)}</p>`,
    ),
  };
}

// ------------------------------------------------- aviso à distribuição

const RODAPE_DA_DISTRIBUICAO = 'Aviso da distribuição do RegemCast (AVISO_DISTRIBUICAO_EMAIL). Só a equipe da DMS recebe.';

/** Pedido de acesso ou conta nova, para a distribuição acompanhar. */
export function emailAvisoDaDistribuicao(
  para: string,
  assunto: string,
  linhas: ReadonlyArray<[string, string | null | undefined]>,
  link?: string,
): EmailParaEnviar {
  const uteis = linhas.filter(([, v]) => typeof v === 'string' && v.trim());
  const texto = uteis.map(([r, v]) => `${r}: ${v}`).join('\n') + (link ? `\n\nVer no console: ${link}` : '');
  const tabela = uteis
    .map(
      ([r, v]) =>
        `<tr><td style="padding:4px 12px 4px 0;font-size:14px;color:${SUAVE};white-space:nowrap">${escapar(r)}</td><td style="padding:4px 0;font-size:14px;color:${AMEIXA};word-break:break-word">${escapar(String(v))}</td></tr>`,
    )
    .join('');
  return {
    para,
    assunto,
    texto,
    html: moldura(
      assunto,
      `<table role="presentation" style="margin:0 0 16px;border-collapse:collapse">${tabela}</table>${link ? `<p style="margin:0 0 8px;font-size:14px"><a href="${escapar(link)}" style="color:${AMEIXA}">Ver no console da distribuição</a></p>` : ''}`,
      RODAPE_DA_DISTRIBUICAO,
    ),
  };
}

// ------------------------------------------------- avisos de segurança (Hub DMS)

const RODAPE_DE_SEGURANCA = 'Este aviso de segurança vai sempre ao dono da conta e não se desliga.';

const lista = (itens: readonly string[]) =>
  `<ul style="margin:0 0 16px;padding-left:20px;font-size:14px;line-height:1.6;color:${SUAVE}">${itens.map((i) => `<li>${escapar(i)}</li>`).join('')}</ul>`;
const paragrafo = (t: string) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:${SUAVE}">${t}</p>`;
const botao = (link: string, rotulo: string) =>
  `<p style="margin:0 0 8px;text-align:center"><a href="${escapar(link)}" style="display:inline-block;background:${LIMA};color:${AMEIXA};font-weight:bold;text-decoration:none;border-radius:12px;padding:14px 28px;font-size:16px">${escapar(rotulo)}</a></p>`;

/**
 * Um aplicativo foi ligado à conta pela autorização por clique (ou ganhou mais
 * permissões). Vai ao dono a cada ligação nova, mesmo quando foi ele quem
 * autorizou: é o recibo, e o alarme se não foi ele (Padrão DMS §3, decisão B1-4).
 */
export function emailAplicativoLigado(
  para: string,
  d: {
    nome: string;
    aplicativo: string;
    contaNome: string;
    contaQuePede: { nome: string; cnpj: string | null };
    quando: string;
    liberadas: readonly string[];
    /** Alguma das liberadas grava (rascunho ou pedido de disparo, F5 parte D): as frases do que ele pode e não pode mudam. */
    grava?: boolean;
    /** `nova`: a primeira ligação; `mais`: ganhou permissões; `renovada`: autorizou de novo, com as mesmas. */
    tipo: 'nova' | 'mais' | 'renovada';
    link: string;
  },
): EmailParaEnviar {
  const primeiroNome = d.nome.trim().split(/\s+/)[0] || d.nome;
  const quem = d.contaQuePede.cnpj ? `${d.contaQuePede.nome} no ${d.aplicativo} (CNPJ ${d.contaQuePede.cnpj})` : `${d.contaQuePede.nome} no ${d.aplicativo} (sem CNPJ)`;
  const assunto =
    d.tipo === 'nova'
      ? `Você ligou o ${d.aplicativo} à sua conta do RegemCast`
      : d.tipo === 'mais'
        ? `Você liberou mais permissões ao ${d.aplicativo} no RegemCast`
        : `Você autorizou de novo o ${d.aplicativo} no RegemCast`;
  const feito =
    d.tipo === 'nova' ? `foi ligada ao ${d.aplicativo}` : d.tipo === 'mais' ? `liberou mais permissões ao ${d.aplicativo}` : `autorizou de novo o ${d.aplicativo}`;
  const abertura = `${primeiroNome}, ${d.quando}, a conta ${d.contaNome} do RegemCast ${feito}, a pedido da conta ${quem}.`;
  // Com gravação, o "pode ver" e o "não pode enviar" deixariam de ser verdade: pela ligação, o disparo só sai por pedido
  // aprovado na conta (`SO_PELO_PEDIDO`), e o rascunho e a pausa são só os do próprio aplicativo.
  const naoPode = d.grava
    ? `Ele não pode disparar sem você, ou quem você autorizou, aprovar no RegemCast, mexer no que não é dele nem ver a sua lista de contatos.`
    : `Ele não pode enviar mensagens, mudar campanhas nem ver a sua lista de contatos.`;
  const liberado = d.grava ? `Liberado ao ${d.aplicativo}:` : `O ${d.aplicativo} pode ver:`;
  const conferir = 'Foi você? Não precisa fazer nada. Não foi você? Desligue agora em Integrações › Aplicativos conectados e troque a sua senha.';

  return {
    para,
    assunto,
    texto: `${abertura}\n\n${liberado}\n${d.liberadas.map((l) => `- ${l}`).join('\n')}\n\n${naoPode}\n\n${conferir}\n\nAplicativos conectados: ${d.link}`,
    html: moldura(
      assunto,
      `${paragrafo(escapar(abertura))}
<p style="margin:0 0 8px;font-size:15px;color:${AMEIXA}"><strong>${escapar(liberado)}</strong></p>
${lista(d.liberadas)}
${paragrafo(escapar(naoPode))}
${paragrafo(`<strong style="color:${AMEIXA}">Foi você?</strong> Não precisa fazer nada. <strong style="color:${AMEIXA}">Não foi você?</strong> Desligue agora em Integrações › Aplicativos conectados e troque a sua senha.`)}
${botao(d.link, 'Ver aplicativos conectados')}`,
      RODAPE_DE_SEGURANCA,
    ),
  };
}

/**
 * A ligação nasceu sozinha de um token emitido pela distribuição (a troca
 * automática, decisão F2-3): o alcance é o mesmo, a forma mudou, e agora o dono
 * vê e desliga a ligação em "Aplicativos conectados".
 */
export function emailLigacaoMudouDeForma(
  para: string,
  d: { nome: string; aplicativo: string; desde: string; liberadoEm: string; permissoes: readonly string[]; link: string },
): EmailParaEnviar {
  const primeiroNome = d.nome.trim().split(/\s+/)[0] || d.nome;
  const assunto = `O acesso do ${d.aplicativo} à sua conta mudou de forma`;
  const abertura = `${primeiroNome}, desde ${d.desde} o ${d.aplicativo} lê a sua conta do RegemCast por uma ligação nova. Ele continua vendo só o que foi liberado em ${d.liberadoEm}:`;
  const diferenca = 'Você não precisa fazer nada. A diferença: agora você vê essa ligação e desliga quando quiser, em Integrações › Aplicativos conectados.';

  return {
    para,
    assunto,
    texto: `${abertura}\n${d.permissoes.map((p) => `- ${p}`).join('\n')}\n\n${diferenca}\n\nAplicativos conectados: ${d.link}`,
    html: moldura(assunto, `${paragrafo(escapar(abertura))}\n${lista(d.permissoes)}\n${paragrafo(escapar(diferenca))}\n${botao(d.link, 'Ver aplicativos conectados')}`, RODAPE_DE_SEGURANCA),
  };
}

const RODAPE_DO_PEDIDO = 'Este e-mail vai a quem aprova disparos nesta conta. Ele nunca traz código: aprovar só se faz na tela do Regemcast.';

/**
 * Outro produto da DMS pediu um disparo (Hub DMS, F5 parte B): vai a quem pode
 * aprovar (o dono e quem ele autorizou), na hora do pedido e no lembrete da
 * metade do prazo. Nunca traz código: a aprovação pede o aplicativo
 * autenticador, na tela (decisão F5-1).
 */
export function emailPedidoDeDisparo(
  para: string,
  d: {
    nome: string;
    aplicativo: string;
    campanha: string;
    quando: string;
    pessoas: number;
    custo: string | null;
    cupom: string | null;
    venceEm: string;
    lembrete: boolean;
    link: string;
  },
): EmailParaEnviar {
  const primeiroNome = d.nome.trim().split(/\s+/)[0] || d.nome;
  const assunto = d.lembrete
    ? `Lembrete: o ${d.aplicativo} espera a sua aprovação para disparar ${d.campanha}`
    : `O ${d.aplicativo} pede para disparar a campanha ${d.campanha}`;
  const abertura = d.lembrete
    ? `${primeiroNome}, o pedido do ${d.aplicativo} para disparar a campanha ${d.campanha} ainda espera uma resposta.`
    : `${primeiroNome}, ${d.quando}, o ${d.aplicativo} pediu para disparar a campanha ${d.campanha}:`;
  const itens = [
    `para ${d.pessoas} ${d.pessoas === 1 ? 'pessoa que aceitou' : 'pessoas que aceitaram'} receber;`,
    ...(d.custo ? [`custo estimado de cerca de ${d.custo};`] : []),
    ...(d.cupom ? [`com o cupom ${d.cupom}.`] : []),
  ];
  const prazo = `Nada sai sem a aprovação. O pedido vence ${d.venceEm}; vencido, nada é enviado.`;
  const codigo = 'Para aprovar, o Regemcast pede o código do seu aplicativo autenticador. Este e-mail nunca traz código.';

  return {
    para,
    assunto,
    texto: `${abertura}\n${itens.map((i) => `- ${i}`).join('\n')}\n\n${prazo}\n\n${codigo}\n\nVer o pedido: ${d.link}`,
    html: moldura(
      assunto,
      `${paragrafo(escapar(abertura))}
${lista(itens)}
${paragrafo(escapar(prazo))}
${botao(d.link, 'Ver o pedido')}
${paragrafo(escapar(codigo))}`,
      RODAPE_DO_PEDIDO,
    ),
  };
}

/**
 * Aviso de fim do grátis (7 dias, 3 dias e no dia).
 *
 * Diz a data exata em que os DISPAROS param e o que continua funcionando — quem
 * lê "sua conta será bloqueada" acha que perde os contatos e os modelos.
 */
export function emailFimDoGratis(
  para: string,
  nomeConta: string,
  gratisAte: Date,
  disparosParamEm: Date,
  link: string,
  /** `regemDesligado`: o grátis terminou porque a integração com o Regem foi desligada. */
  opcoes: { regemDesligado?: boolean } = {},
): EmailParaEnviar {
  const fmt = (d: Date) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const hoje = gratisAte.getTime() <= Date.now();
  const titulo = opcoes.regemDesligado
    ? 'A gratuidade do Regem terminou'
    : hoje
      ? 'Seu mês grátis terminou'
      : `Seu mês grátis termina em ${fmt(gratisAte)}`;
  const frase = opcoes.regemDesligado
    ? `A integração de ${nomeConta} com o Regem foi desligada, e com ela a gratuidade do RegemCast. Escolha um plano para continuar disparando — ou ligue a integração de novo.`
    : hoje
      ? `O mês grátis de ${nomeConta} no RegemCast terminou. Escolha um plano para continuar disparando.`
      : `O mês grátis de ${nomeConta} no RegemCast termina em ${fmt(gratisAte)}. Escolha um plano para os disparos não pararem.`;
  const corte =
    `Sem plano pago, os disparos param em ${fmt(disparosParamEm)}. Contatos, modelos e histórico continuam na sua conta.` +
    (opcoes.regemDesligado ? '' : ' Usa o Regem? Quem usa o Regem não paga o RegemCast: é só ativar a integração (fale com o suporte).');

  return {
    para,
    assunto: titulo,
    texto: `${frase}\n\n${corte}\n\nEscolher plano: ${link}`,
    html: moldura(
      titulo,
      `<p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:${SUAVE}">${escapar(frase)}</p>
<p style="margin:0 0 24px;font-size:14px;line-height:1.5;color:${SUAVE}">${escapar(corte)}</p>
<p style="margin:0;text-align:center"><a href="${escapar(link)}" style="display:inline-block;background:${LIMA};color:${AMEIXA};font-weight:bold;text-decoration:none;border-radius:12px;padding:14px 28px;font-size:16px">Escolher plano</a></p>`,
    ),
  };
}
