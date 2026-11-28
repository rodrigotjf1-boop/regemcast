/**
 * Superfície HTTP da sessão.
 *
 * O cookie é gravado e limpo AQUI, não no service: cookie é detalhe de HTTP, e
 * manter isso fora da regra deixa o service testável sem simular um `Response`
 * do express.
 *
 * O token é o ÚNICO campo que o service devolve e o controller não repassa: ele
 * vai para o cookie httpOnly e some do corpo. Devolver o token no JSON anularia
 * o httpOnly — qualquer XSS leria a resposta do login e levaria a sessão.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';

import type { UsuarioAutenticado } from '../../common/auth.guard';
import { ipDoCliente } from '../../common/ip-cliente';
import { Publico } from '../../common/publico.decorator';
import { UsuarioAtual } from '../../common/usuario-atual.decorator';
import {
  AuthService,
  type CnpjDoConvite,
  type MetaRequisicao,
  type PreviaConvite,
  type RespostaEu,
  type RespostaSessao,
  type SituacaoDoCadastro,
} from './auth.service';
import { gravarCookieSessao, limparCookieSessao } from './cookie';
import { gravarCookiePreLogin, lerCookiePreLogin, limparCookiePreLogin } from './cookie-pre-login';
import { AceitarConviteDto, CnpjConviteDto, TokenConviteDto } from './dto/aceitar-convite.dto';
import { CadastrarDto, CodigoCadastroDto } from './dto/cadastro.dto';
import { LoginDto } from './dto/login.dto';
import { EsqueciSenhaDto, RedefinirSenhaDto } from './dto/recuperar-senha.dto';
import { CodigoSegundaEtapaDto } from './dto/segunda-etapa.dto';
import { TrocarSenhaDto } from './dto/trocar-senha.dto';
import { SegundaEtapaService } from './segunda-etapa.service';

/**
 * A sessão como o APLICATIVO a recebe: o token vem junto, porque fora do
 * navegador não existe cookie. Na web esta forma não é usada.
 */
export type RespostaSessaoApp = RespostaSessao & { token: string };

/** Resposta do login para quem tem duas etapas: nada de sessão ainda. */
export interface RespostaSegundaEtapa {
  etapa: 'codigo';
  metodo: 'email' | 'app';
  emailMascarado: string;
}

export function metaDoRequest(req: Request): MetaRequisicao {
  const ua = req.headers['user-agent'];
  return {
    ip: ipDoCliente(req),
    userAgent: typeof ua === 'string' ? ua.slice(0, 300) : undefined,
  };
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly segundaEtapa: SegundaEtapaService,
  ) {}

  @Publico()
  // Aperta de verdade em relação ao teto global de 120/min: 8 tentativas por
  // minuto por IP é confortável para quem digitou errado e inviável para quem
  // está varrendo senha.
  @Throttle({ default: { ttl: 60_000, limit: 8 } })
  @HttpCode(HttpStatus.OK)
  @Post('login')
  @ApiOperation({
    summary: 'Entrar com e-mail e senha',
    description: 'Com duas etapas ligadas, não abre sessão: devolve { etapa: "codigo" } e a pré-sessão em cookie.',
  })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RespostaSessao | RespostaSessaoApp | RespostaSegundaEtapa> {
    const doApp = dto.dispositivo === 'app';
    const resultado = await this.auth.login(dto, metaDoRequest(req));

    if (resultado.tipo === 'sessao') {
      gravarCookieSessao(res, resultado.sessao.token);
      // Fora do navegador não existe cookie: o app recebe o token no corpo e o
      // guarda no cofre do sistema. Na web ele continua SÓ no cookie httpOnly,
      // que é o que impede um XSS de ler a sessão.
      return doApp
        ? { ...resultado.sessao.resposta, token: resultado.sessao.token }
        : resultado.sessao.resposta;
    }

    const { preToken, emailMascarado } = await this.segundaEtapa.iniciar(
      resultado.usuario,
      doApp ? 'app' : 'web',
    );
    gravarCookiePreLogin(res, preToken);
    return { etapa: 'codigo', metodo: resultado.usuario.metodo, emailMascarado };
  }

  @Publico()
  // Mais apertado que o da senha: aqui só há um milhão de combinações. A trava
  // por usuário (5 erros) é a proteção principal; este teto segura o IP.
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  @Post('login/codigo')
  @ApiOperation({ summary: 'Segunda etapa do login: confere o código e abre a sessão' })
  async confirmarCodigo(
    @Body() dto: CodigoSegundaEtapaDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RespostaSessao | RespostaSessaoApp> {
    const meta = metaDoRequest(req);
    const { usuarioId, metodo, escopo } = await this.segundaEtapa.confirmar(
      lerCookiePreLogin(req),
      dto.codigo,
      meta,
    );
    const { token, resposta } = await this.auth.sessaoAposSegundaEtapa(usuarioId, metodo, meta, escopo);
    // A pré-sessão já cumpriu o papel: não fica um segundo caminho aberto.
    limparCookiePreLogin(res);
    gravarCookieSessao(res, token);
    return escopo === 'app' ? { ...resposta, token } : resposta;
  }

  @Publico()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @HttpCode(HttpStatus.OK)
  @Post('login/reenviar')
  @ApiOperation({ summary: 'Reenvia o código de login por e-mail' })
  async reenviarCodigo(@Req() req: Request): Promise<{ emailMascarado: string }> {
    return this.segundaEtapa.reenviar(lerCookiePreLogin(req));
  }

  @HttpCode(HttpStatus.OK)
  @Post('sair')
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Encerrar a sessão (invalida o token em todos os dispositivos)' })
  async sair(
    @UsuarioAtual() usuario: UsuarioAutenticado,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ mensagem: string }> {
    // Limpar o cookie primeiro: se a invalidação no banco falhar, quem está no
    // navegador ainda sai, em vez de continuar logado com um 500 na tela. Quem
    // copiou o token é derrubado no passo seguinte, pelo token_versao.
    limparCookieSessao(res);
    return this.auth.sair(usuario, metaDoRequest(req));
  }

  /** Renova a sessão do aplicativo. Sessão de navegador não passa por aqui. */
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  @Post('renovar')
  @ApiOperation({ summary: 'Token novo para o aplicativo, a partir da sessão atual' })
  renovar(@UsuarioAtual() usuario: UsuarioAutenticado): Promise<{ token: string; expiraEm: string }> {
    return this.auth.renovarSessaoDoApp(usuario);
  }

  @Get('eu')
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Usuário e conta da sessão atual' })
  async eu(@UsuarioAtual() usuario: UsuarioAutenticado): Promise<RespostaEu> {
    return this.auth.eu(usuario);
  }

  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  @Post('senha')
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Trocar a própria senha (encerra todas as sessões)' })
  async trocarSenha(
    @UsuarioAtual() usuario: UsuarioAutenticado,
    @Body() dto: TrocarSenhaDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ mensagem: string }> {
    const resposta = await this.auth.trocarSenha(usuario, dto, metaDoRequest(req));
    // A troca incrementa token_versao, então o cookie que chegou neste request
    // já não vale mais: limpar evita um 401 confuso no próximo clique.
    limparCookieSessao(res);
    return resposta;
  }

  @Publico()
  // Por IP. O espaçamento por e-mail (60 s, 5 por hora) fica no serviço de
  // códigos — somados, ninguém usa a rota para encher a caixa de alguém.
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @HttpCode(HttpStatus.OK)
  @Post('senha/esqueci')
  @ApiOperation({ summary: 'Pede o código para criar uma senha nova (resposta sempre igual)' })
  esqueciSenha(@Body() dto: EsqueciSenhaDto, @Req() req: Request): { mensagem: string } {
    return this.auth.esqueciSenha(dto.email, metaDoRequest(req));
  }

  @Publico()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  @Post('senha/redefinir')
  @ApiOperation({ summary: 'Cria a senha nova com o código do e-mail (derruba as sessões)' })
  redefinirSenha(@Body() dto: RedefinirSenhaDto, @Req() req: Request): Promise<{ mensagem: string }> {
    return this.auth.redefinirSenha(dto, metaDoRequest(req));
  }

  // ---------------------------------------------- cadastro direto (CADASTRO_ABERTO)

  @Publico()
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('cadastro')
  @ApiOperation({ summary: 'Se o cadastro direto está aberto e se a semana tem vaga' })
  async situacaoCadastro(): Promise<SituacaoDoCadastro> {
    return this.auth.situacaoCadastro();
  }

  @Publico()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @HttpCode(HttpStatus.OK)
  @Post('cadastro/codigo')
  @ApiOperation({ summary: 'Confere o CNPJ e manda o código ao e-mail de quem cria a conta' })
  async codigoCadastro(@Body() dto: CodigoCadastroDto): Promise<{ emailMascarado: string; minutos: number; razaoSocial: string }> {
    return this.auth.enviarCodigoCadastro(dto);
  }

  @Publico()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('cadastro')
  @ApiOperation({ summary: 'Cria a conta pelo cadastro direto (já autenticado)' })
  async cadastrar(
    @Body() dto: CadastrarDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RespostaSessao | RespostaSessaoApp> {
    const { token, resposta } = await this.auth.cadastrar(dto, metaDoRequest(req));
    gravarCookieSessao(res, token);
    return resposta;
  }

  @Publico()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  @Get('convite/:token')
  @ApiOperation({ summary: 'Dados do convite, para preencher a tela de cadastro' })
  async previaConvite(@Param('token') token: string): Promise<PreviaConvite> {
    return this.auth.previaConvite(token);
  }

  @Publico()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @HttpCode(HttpStatus.OK)
  @Post('convite/cnpj')
  @ApiOperation({ summary: 'Consulta o CNPJ na Receita durante o convite' })
  async cnpjConvite(@Body() dto: CnpjConviteDto): Promise<CnpjDoConvite> {
    return this.auth.consultarCnpjConvite(dto.token, dto.cnpj);
  }

  @Publico()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @HttpCode(HttpStatus.OK)
  @Post('convite/codigo')
  @ApiOperation({ summary: 'Envia o código de confirmação para o e-mail do convite' })
  async codigoConvite(@Body() dto: TokenConviteDto): Promise<{ emailMascarado: string; minutos: number }> {
    return this.auth.enviarCodigoConvite(dto.token);
  }

  @Publico()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('convite/aceitar')
  @ApiOperation({ summary: 'Aceitar o convite e criar a conta (já autenticado)' })
  async aceitarConvite(
    @Body() dto: AceitarConviteDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RespostaSessao | RespostaSessaoApp> {
    const { token, resposta } = await this.auth.aceitarConvite(dto, metaDoRequest(req));
    gravarCookieSessao(res, token);
    return resposta;
  }
}
