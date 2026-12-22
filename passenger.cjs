// cPanel "Setup Node.js App" (Phusion Passenger) needs a CommonJS startup file; the API itself is ES modules.
// Set this file as the Application startup file. Passenger hooks http.Server#listen, so src/server.js runs unchanged.
// See docs/05-DEPLOYMENT_CPANEL.md.
import('./src/server.js').catch((error) => {
  console.error('Failed to start the API', error);
  process.exit(1);
});
