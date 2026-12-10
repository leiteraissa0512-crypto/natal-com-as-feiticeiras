# Natal com as Feiticeiras

Versão preparada para publicação com banco Neon e hospedagem Render.

## Arquivos
- `index.html`: página visual original, preservada, com o sorteio conectado à API.
- `server.js`: servidor e API que registram os resultados no Neon.
- `package.json`: dependência e comando de inicialização.
- `render.yaml`: configuração de serviço para Render Blueprint.

## Configuração
O serviço precisa da variável de ambiente `DATABASE_URL`, com a connection string do banco Neon. Configure-a no Render como segredo/variável privada. Não coloque essa chave no HTML, no GitHub ou em mensagens.

Na primeira inicialização, o servidor cria as tabelas e cadastra os 31 prêmios. O estoque não é reiniciado em reinicializações: itens existentes no banco são preservados.

O sorteio é serializado no banco para evitar que duas pessoas recebam a mesma última unidade. O identificador do navegador é salvo no armazenamento local do próprio navegador; voltar pelo mesmo navegador mostra o resultado já registrado. Limpar os dados do navegador ou usar outro aparelho/navegador pode gerar um novo identificador.
