# Notas de versão

O projeto ainda não usa versões numeradas. As entradas seguem os pull requests mesclados na `main`, da mais recente para a mais antiga.

## Logs e observabilidade

Antes, o projeto quase não registrava nada: respostas 4xx/5xx e falhas ao cadastrar um domínio não deixavam rastro em `docker logs`. Agora cada requisição HTTP, cada movimentação de domínio, cada job do worker e cada falha (com a causa real de erros de rede) viram uma linha de log estruturada.

Novidades:
- Logger compartilhado em `packages/domain-core` (`DOMAINHUNTER_LOG_LEVEL`, `DOMAINHUNTER_LOG_FORMAT`), com máscara automática de tokens, senhas e cookies.
- Access log no `server` e no `web`; log das chamadas do painel à API; log de login, 401/403 e gestão de tokens.
- O `automations` registra inicialização, início/fim/falha de cada job e resultado dos envios de notificação.
- O worker passou a tratar a falha de um ciclo (`worker.tick_failed`) em vez de deixar uma rejeição não tratada derrubar o processo.
- Rotação de logs no Compose (10 MB, 5 arquivos por serviço).

Não há mudança incompatível: sem as variáveis novas, o nível é `info` e o formato é texto. Veja [Logs e observabilidade](configuracao.md#logs-e-observabilidade).

## Autenticação por token na API (PR #2)

**Mudança incompatível.** A API passou a exigir `Authorization: Bearer` em todas as rotas, exceto `GET /health`. Servidor e painel recusam iniciar sem `DOMAINHUNTER_API_TOKEN`, e o Docker Compose exige a variável.

**Como atualizar:** gere um token (`openssl rand -base64 48`), defina-o no servidor e no painel e ajuste scripts e integrações para enviar o cabeçalho. Crie tokens individuais `read` ou `write` em `/settings/tokens`.

Novidades:
- Token de administração e tokens `dh_…` com escopo, expiração e revogação; o banco guarda só o hash SHA-256 (migração v7).
- Rotas `POST /api-tokens`, `GET /api-tokens` e `DELETE /api-tokens/:id`, e página `/settings/tokens` no painel.
- Limitador de falhas por IP (20 por minuto) que nunca bloqueia credencial válida, com memória limitada e `DOMAINHUNTER_TRUST_PROXY` opcional.
- `DOMAINHUNTER_API_AUTH=disabled` apenas para desenvolvimento, com aviso na inicialização.

## Evolução inspirada no Domain Locker (PR #1)

Funcionalidades:
- Avisos de expiração em várias antecedências (padrão 90, 30, 7 e 2 dias) (migração v2).
- Notas e tags por domínio, com busca e filtros na API e no painel (migração v3).
- Canais de notificação ntfy, Discord, Telegram e Apprise, além do e-mail.
- Preferências de alerta por evento, canal e domínio, com padrão global e ação em lote (migração v4).
- Exportação iCal de expirações e janelas de liberação.
- Importação e exportação em CSV e JSON, e cadastro em lote.
- Dashboard de estatísticas em `/` e `GET /stats`.
- Prioridade definida manualmente (migração v5).
- Limitador de consultas iniciais com pausa em `RATE_LIMIT`.
- Migrações de banco versionadas por `PRAGMA user_version`.

Correções feitas na revisão:
- O servidor agora recebe as variáveis dos canais de notificação, para a matriz de preferências refletir os canais ativos.
- Despacho de notificações com reserva atômica (`locked_at`) e novas tentativas com espera crescente e `Retry-After` (migração v6).
- O primeiro aviso de expiração não se perde mais quando o domínio já está dentro da janela.
- Domínio removido pode ser cadastrado de novo e é reativado.
- Lote e importação não estouram mais o tempo da requisição: as consultas iniciais vão para a fila.
- Proteção de fórmulas em CSV cobre TAB e CR, e a importação devolve o valor original das notas.
- Reimportar uma exportação não fixa mais prioridades calculadas (`priority_manual`).
- `claimNext` passou a respeitar `next_retry_at`.

## Limitações conhecidas

- Duas instâncias abrindo um banco novo ao mesmo tempo podem disputar a migração (sem `busy_timeout`).
- Após atualizar, um aviso de expiração já enviado pode ser repetido uma vez.
- O feed `.ics` exige cookie ou token, então não pode ser assinado direto por apps de calendário que não enviam cabeçalhos.
- Falha parcial ao gravar tags em lote é reportada como `invalid`.
- `DELETE` das preferências de um domínio também apaga regras de canais hoje inativos.
- O limitador de consultas iniciais espaça por domínio novo, não por fonte.

## Próximas fases (não implementadas)

Diferença de WHOIS/RDAP entre consultas, resumo semanal por e-mail, feeds RSS e métricas Prometheus, verificações de DNS e SSL, preço máximo, uptime e subdomínios, multiusuário e SSO, internacionalização e outros TLDs.
