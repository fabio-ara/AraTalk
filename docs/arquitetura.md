# Arquitetura

Este documento descreve como o AraTalk transforma áudio compartilhado em transcrição, tradução e histórico de estudo. O `README.md` apresenta o produto; aqui o foco é o caminho técnico.

## Pipeline

O fluxo atual é:

```text
aba compartilhada -> captura no navegador -> conversão do áudio -> motor de fala -> reconstrução -> interface e sessão salva
```

A captura usa [`navigator.mediaDevices.getDisplayMedia()`](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia), isto é, o mecanismo do navegador para compartilhar uma aba com áudio (MDN Web Docs, 2026a). Depois disso, a [Web Audio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API) converte o sinal para um formato simples e estável: áudio mono, com uma única trilha, em 16 kHz, isto é, 16 mil amostras por segundo (MDN Web Docs, 2026b). Esse formato alimenta tanto o modo local quanto os providers externos.

## Motores de fala

AraTalk trabalha com duas rotas.

A primeira é local. O app usa [Whisper](https://arxiv.org/abs/2212.04356) no navegador por meio do [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js/index), com execução em ONNX no cliente (Radford et al., 2022; Hugging Face, 2026; ONNX Runtime, 2026). Em termos práticos, isso significa que a transcrição pode acontecer no próprio navegador. Nos testes do projeto, `Whisper Small` teve bom equilíbrio entre inteligibilidade e continuidade de leitura.

A segunda rota usa providers externos. [Speechmatics](https://docs.speechmatics.com/api-ref/realtime-transcription-websocket), [Soniox](https://soniox.com/docs/stt/rt/real-time-transcription), [Azure Speech](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-translation), [Deepgram](https://developers.deepgram.com/docs/live-streaming-audio) e [Gladia](https://docs.gladia.io/chapters/live-stt/quickstart) entram no mesmo pipeline, mas com motores e recursos próprios (Speechmatics, 2026; Soniox, 2026; Microsoft, 2026a; Deepgram, 2026a; Gladia, 2026a). Alguns entregam tradução no mesmo fluxo; outros se destacam mais pela transcrição em tempo real.

## Leitura ao vivo e histórico

A interface não espera uma frase perfeita para mostrar algo útil. Resultados parciais alimentam a célula `Ao vivo`. Resultados finais passam por uma etapa de reconstrução antes de entrar no histórico consolidado.

Essa reconstrução acontece em [`src/lib/reconstruction.ts`](../src/lib/reconstruction.ts). Ela reduz repetições, absorve sobreposições comuns entre blocos vizinhos e segura uma pequena cauda mutável até haver contexto suficiente para consolidar o trecho anterior. O objetivo não é reescrever livremente o conteúdo, mas evitar que o histórico fique fragmentado ou visualmente instável.

## Sessões e exportação

As sessões ficam no `localStorage` do navegador. A exportação em `.txt` serve para leitura direta. A exportação em `.json` guarda o texto, a tradução, metadados e `debugLogs`. Como no README, aqui `JSON` significa apenas um formato estruturado de arquivo, útil para salvar informação de maneira organizada.

## Decisões de interface

A interface é mobile-first. O painel principal concentra motor, modelo, língua de entrada, língua de tradução, escolha da aba e comandos de captura. O histórico consolidado ocupa a região central. A célula `Ao vivo` fica próxima ao rodapé útil para preservar leitura contínua durante a sessão.

Os idiomas aparecem por nome legível na própria língua, sem bandeiras. Isso evita confundir língua com país e reduz ruído visual.

## Escopo educacional

O núcleo técnico do produto também responde ao objetivo educacional. O AraTalk foi pensado para transformar fala real em material de leitura e revisão sem exigir que o usuário reorganize tudo manualmente depois. Essa base prepara as camadas futuras do produto, como transcrição fonética, definições e exercícios com assistência de inteligência artificial.

## Evolução prevista

A síntese de fala ainda não está implantada, mas o desenho do produto já a considera. A meta é permitir uma experiência mais bidirecional: ouvir em uma língua, acompanhar em outra e, mais adiante, responder com apoio de voz sintetizada no idioma de destino.

## Referências citadas

Deepgram. (2026a). *Live Streaming Audio*. <https://developers.deepgram.com/docs/live-streaming-audio>

Gladia. (2026a). *Live STT quickstart*. <https://docs.gladia.io/chapters/live-stt/quickstart>

Hugging Face. (2026). *Transformers.js documentation*. <https://huggingface.co/docs/transformers.js/index>

MDN Web Docs. (2026a). *MediaDevices: getDisplayMedia()*. <https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia>

MDN Web Docs. (2026b). *Web Audio API*. <https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API>

Microsoft. (2026a). *Speech translation overview*. <https://learn.microsoft.com/en-us/azure/ai-services/speech-service/speech-translation>

ONNX Runtime. (2026). *Get started with ONNX Runtime Web*. <https://onnxruntime.ai/docs/get-started/with-javascript/web.html>

Radford, A., Kim, J. W., Xu, T., Brockman, G., McLeavey, C., & Sutskever, I. (2022). *Robust Speech Recognition via Large-Scale Weak Supervision*. <https://arxiv.org/abs/2212.04356>

Soniox. (2026). *Real-time transcription*. <https://soniox.com/docs/stt/rt/real-time-transcription>

Speechmatics. (2026). *Realtime transcription WebSocket API*. <https://docs.speechmatics.com/api-ref/realtime-transcription-websocket>
