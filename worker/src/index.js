import { serveSite } from './routes.js';

export default {
  async fetch(request, env) {
    return serveSite(request, env);
  },
};
