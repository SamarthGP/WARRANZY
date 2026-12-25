import { createApp } from './app.js';
import { getConfig } from './config.js';

const config = getConfig();
const app = createApp();

app.listen(config.port, () => {
  console.log(
    `[fetch-bills-server] Listening on http://localhost:${config.port}`
  );
});
