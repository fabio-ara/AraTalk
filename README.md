# AraTalk

AraTalk é um aplicativo web de código aberto, sob licença MIT, para transcrição, tradução em tempo real e estudo de idiomas com inteligência artificial. O app ouve a fala em uma língua, transforma essa fala em texto quase em tempo real, mostra a tradução e preserva o material para revisão posterior. Hoje o foco está em reconhecimento de fala e tradução; a síntese de fala, isto é, a etapa em que o texto volta como voz, já faz parte do desenho do produto e será implantada progressivamente.

O projeto foi pensado primeiro para o estudante-trabalhador. A ideia é reduzir o esforço de organizar o que foi ouvido para que sobre mais energia para aprender. Por isso, o mesmo fluxo serve tanto para acompanhar uma conversa multilíngue quanto para revisar vocabulário, comparar estruturas entre línguas e voltar depois ao que foi dito.

AraTalk pode ser usado em estudo autodidata, aulas, reuniões e videochamadas em que nem todos dominam os mesmos idiomas. Também pode servir em situações em que as pessoas ensinam umas às outras seus próprios idiomas enquanto conversam. Mesmo assim, o app não pretende substituir estudo consistente nem professores nativos e credenciados, com formação acadêmica, preparo pedagógico formal e repertório cultural. Seu papel é apoiar, organizar e complementar.

## O que já funciona

O app captura o áudio de uma aba do Chrome, mostra uma célula `Ao vivo` para leitura imediata, consolida trechos quando há estabilidade suficiente, separa `Original` e `Tradução`, salva sessões no navegador e exporta o resultado em `.txt` e `.json`. Nesse contexto, `.json` é apenas um formato de arquivo estruturado, útil para guardar texto, configurações e registros técnicos da sessão.

Há duas rotas principais de uso. A primeira é local: o app usa [Whisper](https://arxiv.org/abs/2212.04356) no próprio navegador por meio do [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js/index), o que permite operar sem chave de API externa (Radford et al., 2022; Hugging Face, 2026). Nos testes do projeto, `Whisper Small` se mostrou uma opção forte para uso real.

A segunda rota usa providers externos. O projeto já organiza integrações com [Speechmatics](https://docs.speechmatics.com/api-ref/realtime-transcription-websocket), [Soniox](https://soniox.com/docs/stt/rt/real-time-transcription), [Azure Speech](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-translation), [Deepgram](https://developers.deepgram.com/docs/live-streaming-audio) e [Gladia](https://docs.gladia.io/chapters/live-stt/quickstart) (Speechmatics, 2026; Soniox, 2026; Microsoft, 2026a; Deepgram, 2026a; Gladia, 2026a). A qualidade final varia conforme idioma, modelo, sotaque, ruído e recursos do serviço escolhido.

## O que vem depois

AraTalk já organiza fala, transcrição e tradução. As próximas camadas previstas aprofundam o lado educacional do produto: transcrição fonética, como IPA, isto é, uma forma padronizada de representar sons da fala; definições; e exercícios gerados com assistência de inteligência artificial.

## Recursos oficiais por motor

| Motor | Papel no app | Recursos oficiais |
| --- | --- | --- |
| Whisper local | Transcrição no navegador sem chave externa. | [Paper do Whisper](https://arxiv.org/abs/2212.04356) e [Transformers.js](https://huggingface.co/docs/transformers.js/index). |
| Speechmatics | Transcrição em tempo real com tradução no mesmo ecossistema. | [Realtime API](https://docs.speechmatics.com/api-ref/realtime-transcription-websocket), [translation](https://docs.speechmatics.com/speech-to-text/features/translation) e [plano Free com 3.000 minutos por mês e 2 sessões realtime concorrentes](https://www.speechmatics.com/pricing). |
| Soniox | Transcrição em tempo real com modelos próprios. | [Real-time transcription](https://soniox.com/docs/stt/rt/real-time-transcription), [models](https://soniox.com/docs/stt/models), [pricing](https://soniox.com/pricing) e [aviso oficial sobre créditos gratuitos para novos cadastros em 27 de outubro de 2025](https://soniox.com/blog/2025-10-27-free-credits-update-for-soniox-api). |
| Azure Speech | Reconhecimento e tradução de fala com kit oficial da Microsoft. | [Speech translation overview](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-translation), [language support](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/language-support) e [camada F0 com 5 horas mensais para reconhecimento de fala em tempo real e 5 horas mensais para tradução de fala](https://azure.microsoft.com/en-us/pricing/details/speech/). |
| Deepgram | Transcrição em tempo real com modelos distintos por perfil de uso. | [Live streaming audio](https://developers.deepgram.com/docs/live-streaming-audio), [model](https://developers.deepgram.com/docs/model) e [crédito inicial de US$ 200 para novas contas](https://deepgram.com/pricing). |
| Gladia | Sessão ao vivo iniciada por API e mantida por WebSocket. | [Live STT quickstart](https://docs.gladia.io/chapters/live-stt/quickstart), [features](https://docs.gladia.io/chapters/live-stt/features), [init da sessão live](https://docs.gladia.io/api-reference/v2/live/init) e [plano gratuito com até 10 horas mensais](https://www.gladia.io/pricing). |

As informações acima foram conferidas em 26 de junho de 2026 nas páginas oficiais.

## Idiomas

Na interface, os idiomas aparecem por nome legível na própria língua, e não por siglas ou bandeiras. A documentação pública usa os nomes por extenso em português para manter a leitura mais clara.

## Rodar localmente

```powershell
npm install
npm run dev
```

Abra a URL indicada pelo Vite no Chrome, escolha o motor, o modelo, a língua de entrada e a língua de tradução, selecione a aba com áudio e inicie a captura.

Comandos de validação do repositório:

```powershell
npm run typecheck
npm run verify:reconstruction
npm run build
```

## Documentação

- [Mapa da documentação](docs/README.md)
- [Arquitetura](docs/arquitetura.md)

## Publicação web

<https://fabio-ara.github.io/AraTalk/>

## Referências citadas

Deepgram. (2026a). *Live Streaming Audio*. <https://developers.deepgram.com/docs/live-streaming-audio>

Deepgram. (2026b). *Model*. <https://developers.deepgram.com/docs/model>

Gladia. (2026a). *Live STT quickstart*. <https://docs.gladia.io/chapters/live-stt/quickstart>

Gladia. (2026b). *Live STT features*. <https://docs.gladia.io/chapters/live-stt/features>

Hugging Face. (2026). *Transformers.js documentation*. <https://huggingface.co/docs/transformers.js/index>

Microsoft. (2026a). *Speech translation overview*. <https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-translation>

Radford, A., Kim, J. W., Xu, T., Brockman, G., McLeavey, C., & Sutskever, I. (2022). *Robust Speech Recognition via Large-Scale Weak Supervision*. <https://arxiv.org/abs/2212.04356>

Soniox. (2026). *Real-time transcription*; *Models*. <https://soniox.com/docs/stt/rt/real-time-transcription> <https://soniox.com/docs/stt/models>

Speechmatics. (2026). *Realtime transcription WebSocket API*; *Translation*. <https://docs.speechmatics.com/api-ref/realtime-transcription-websocket> <https://docs.speechmatics.com/speech-to-text/features/translation>
