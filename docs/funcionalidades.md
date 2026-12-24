# Funcionalidades

Visão geral do que o DomainHunter faz hoje. Para detalhes de cada rota, veja a [referência da API](./api.md); para variáveis de ambiente, a [configuração](./configuracao.md).

## 1. Cadastro e consulta de domínios `.br`

- **Cadastro individual** (`POST /domains` ou painel `/domains/new`): valida e normaliza o nome, consulta WHOIS, RDAP e ISAVAIL do Registro.br e grava o estado observado.
- **Cadastro em lote** (até 200 domínios) e **importação** de CSV ou JSON (até 1 MB). O cadastro é imediato; as consultas iniciais ficam enfileiradas e o worker as executa espaçadas (`INITIAL_CHECK_MIN_INTERVAL_MS`), pausando quando uma fonte responde `RATE_LIMIT`.
- **Reativação:** cadastrar de novo um domínio removido o reativa (mesmo `id`, histórico preservado).
- **Exportação** em CSV ou JSON, reimportável sem perdas (inclui tags, notas e prioridade manual). Células com `=`, `+`, `-`, `@`, TAB ou CR recebem proteção contra injeção de fórmulas.
- **Regra de ouro:** a disponibilidade só é confirmada por uma resposta válida do ISAVAIL. Erros de consulta preservam o último estado confirmado.

## 2. Estados, fases e frequência de consulta

Os estados vêm de uma máquina de estados pura (`packages/domain-core/src/state-machine`):

`REGISTERED` → `EXPIRATION_APPROACHING` → `POST_EXPIRATION_MONITORING` → `RELEASE_PENDING` → `RELEASE_PROCESS` / `COMPETITIVE_RELEASE` → `AVAILABLE`, além de `RENEWED`, `UNKNOWN`, `CHECK_FAILED` e `MONITORING_STOPPED`.

A frequência de consulta se adapta à fase:

| Fase | Situação | Frequência |
| --- | --- | --- |
| A | Longo prazo (vence em mais de 45 dias) | 1 vez ao dia |
| B | Pré-expiração (45 dias ou menos) | 4 vezes ao dia |
| C | Pós-expiração | 8 vezes ao dia |
| D | Processo de liberação | 1 vez por hora |
| E | Disponível | em espera |

A prioridade (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`) é calculada pelo estado, ou **fixada manualmente** pelo usuário (`priority_manual`), caso em que deixa de ser recalculada.

## 3. Liberação de domínios (drop catching)

O worker varre as listas oficiais de liberação, candidaturas e competição, e gera eventos como `DOMAIN_RELEASE_DETECTED`, `CANDIDATURE_WINDOW_OPEN`, `COMPETITIVE_PROCESS_DETECTED` e `RELEASE_RESULT_PUBLISHED`. Veja também os READMEs de `packages/providers/src/whois` e `packages/providers/src/isavail`.

## 4. Organização: tags, notas, busca e filtros

- Até 10 tags por domínio (1 a 32 caracteres: letras, números, hífen e underscore, em minúsculas) e notas de até 2000 caracteres.
- Lista com busca (domínio ou notas), filtros por estado, prioridade, monitoramento e tag, e ordenação por domínio, expiração, próxima consulta ou criação. Filtros ficam na URL.
- Pausar e reativar o acompanhamento, consulta manual e remoção.

### Alterações observadas

A página do domínio tem a seção "Alterações observadas", com o que mudou entre consultas bem-sucedidas de WHOIS e RDAP: titular, expiração, criação, última alteração no registro, status (EPP) e servidores DNS, no formato antes → depois. Cada consulta que traz dados diferentes da anterior da mesma fonte guarda um instantâneo (até 50 por domínio); consultas iguais não geram registro e erros de consulta nunca alteram o histórico. Domínios já cadastrados começam o histórico na próxima consulta. Também disponível em `GET /domains/:id/changes`.

## 5. Dashboard de estatísticas

A página inicial do painel (`/`) e `GET /stats` mostram totais, distribuição por estado, fase, prioridade e tag, próximas expirações e liberações, expirações por mês (12 meses) e atividade dos últimos 30 dias. Os gráficos são SVG gerado no servidor, sem JavaScript de terceiros.

## 6. Notificações

- **Canais:** painel (sempre ativo), e-mail (SMTP), ntfy, Discord, Telegram e Apprise. Cada canal só aparece quando suas variáveis estão configuradas.
- **Avisos de expiração em várias antecedências** (padrão 90, 30, 7 e 2 dias; de 1 a 10 valores configuráveis).
- **Preferências por evento e canal**, com padrão global e sobrescritas por domínio, aplicação em lote (até 500 domínios) e trava: o painel nunca é silenciado para eventos `CRITICAL` e `HIGH`. A regra de herança está no [README](../README.md#regra-de-herança-dos-alertas).
- **Entrega confiável:** deduplicação por domínio, evento e data; reserva atômica antes do envio (sem duplicidade entre ciclos do worker, recuperação após 5 min); novas tentativas com espera crescente (30 s, 2 min, 10 min) respeitando `Retry-After`; falha de um canal não afeta os outros. Segredos nunca entram nas mensagens de erro.

- **Monitoramento de DNS (opt-in):** com `DOMAINHUNTER_DNS_MONITOR=true`, o worker consulta, a cada `DOMAINHUNTER_DNS_INTERVAL_HOURS` (padrão 24), os registros A, AAAA, MX, NS, TXT e CNAME dos domínios ACTIVE, espaçados pelo limitador de consultas. Os registros são ordenados antes de comparar e o instantâneo só é gravado quando difere do anterior (até 50 por domínio). A primeira leitura é a linha de base e não gera evento; uma mudança gera `DNS_CHANGED` (prioridade média), com e-mail e webhooks pela infraestrutura de sempre e entrada na linha do tempo. Registro inexistente (NXDOMAIN/ENODATA) é lista vazia; falha de consulta nunca grava instantâneo nem evento. A seção "DNS" da página do domínio mostra os registros atuais e as mudanças, ou avisa que o monitoramento está desligado. O DNS não decide disponibilidade (isso é só do ISAVAIL). Também em `GET /domains/:id/dns`.
- **Monitoramento de SSL (opt-in):** com `DOMAINHUNTER_SSL_MONITOR=true`, o worker lê, a cada `DOMAINHUNTER_SSL_INTERVAL_HOURS` (padrão 24), o certificado que os domínios ACTIVE apresentam na porta 443 (emissor, assunto, SANs, validade, fingerprint SHA-256 e se a cadeia é confiável), espaçado pelo limitador de consultas e sem enviar dados nem fazer requisições HTTP. O instantâneo só é gravado quando o fingerprint ou a confiança mudam (até 50 por domínio). Eventos: `SSL_CHANGED` (certificado novo, prioridade baixa, com a nova expiração), `SSL_EXPIRING` (faltam 30, 14, 7 e 3 dias; alta aos 7 e 3, média nos demais; uma vez por domínio, certificado e antecedência) e `SSL_INVALID` (cadeia não confiável, prioridade média, uma vez por certificado). Domínio sem HTTPS registra "sem certificado" sem evento e erro transitório não altera o último instantâneo. A seção "Certificado SSL" da página do domínio mostra estado, validade, emissor, SANs e fingerprint. Também em `GET /domains/:id/ssl` e em `domainhunter_ssl_certificates{state}` nas métricas.
- **Resumo semanal por e-mail:** o worker envia, no dia e hora configurados (`DOMAINHUNTER_WEEKLY_DIGEST_DAY` e `_HOUR`, fuso America/Sao_Paulo), as próximas expirações (30 dias), janelas e liberações, mudanças de estado da semana, contagem por estado e notificações com falha. A semana ISO (`YYYY-Www`) é reservada no banco antes do envio, então ciclos e processos sobrepostos nunca duplicam; se o envio falha, a reserva é liberada e uma nova tentativa ocorre após espera crescente (até 5 tentativas). O botão "Enviar resumo agora" em `/settings` (`POST /digest/send`) dispara um envio de teste, que não consome a semana.

- **Configurações na tela:** `/settings` edita, sem reiniciar nada, o resumo semanal (dia e hora), o e-mail (destinatário, servidor, porta, TLS, usuário e remetente), o monitoramento de DNS e SSL (liga/desliga, intervalo e servidores DNS) e a URL pública. Cada campo mostra a origem do valor (definido aqui, vindo do ambiente ou padrão) e tem o botão "Restaurar padrão do ambiente"; o botão "Enviar e-mail de teste" valida o SMTP. Senhas, tokens e webhooks continuam só no ambiente: a tela apenas informa se estão configurados. Também em `GET`/`PUT /app-settings`.

## 7. Calendário (iCal)

`GET /calendar.ics` (e `/calendar.ics` no painel) exporta eventos de dia inteiro para expirações (com alarmes nas antecedências configuradas) e janelas de liberação, no fuso America/Sao_Paulo. Use `?domain=<id>` para um domínio.

### Feed RSS

`GET /events.rss` (API, Bearer de leitura) e `/events.rss` (painel, com login) entregam os 50 eventos notificáveis mais recentes em RSS 2.0, com `?domain=<id>` para um domínio. Links dependem de `DOMAINHUNTER_PUBLIC_URL`. O token nunca vai na query string: leitores sem cabeçalhos devem usar o painel.

### Métricas Prometheus

`GET /metrics` expõe contagens de domínios, expirações, notificações, consultas pendentes, certificados SSL por estado e eventos (últimos 30 dias) no formato texto 0.0.4. Veja o `scrape_config` em [api.md](api.md#feed-rss-e-métricas).

## 8. Segurança

- **Painel:** login por senha (`DOMAINHUNTER_PASSWORD`), sessão de 12 h em cookie `SameSite=Lax`; formulários sensíveis (inclusive os de configurações) rejeitam `Origin` diferente de `Host`; todo texto de usuário é escapado.
- **API:** autenticação Bearer em todas as rotas exceto `GET /health`. Token de administração (`DOMAINHUNTER_API_TOKEN`, mínimo 32 caracteres) e tokens `dh_…` com escopo `read` ou `write`, expiração opcional e revogação. O banco guarda só o hash SHA-256. Falha fechada: sem token configurado, o servidor não sobe.
- **Limitador de falhas:** 20 tokens inválidos por minuto por IP resultam em `429`; credencial válida sempre passa. `DOMAINHUNTER_TRUST_PROXY` só deve ser ligado atrás de proxy confiável.
- Gestão de tokens no painel em `/settings/tokens`.

## 9. Operação

- Migrações versionadas do banco (`PRAGMA user_version`, v1 a v12); veja a [arquitetura](./arquitetura.md#banco-de-dados).
- Docker Compose com `server`, `web` e `automations`, volume persistente para o SQLite e painel publicado apenas em `127.0.0.1`.
- CI executa `bash scripts/verify.sh` (lockfile, tipos e testes) em pushes e pull requests.
