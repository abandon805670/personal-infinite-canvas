// Only preloaded in the isolated restart test. Keep its image requests on the fixture server.
import http from 'node:http'
const get = http.get
http.get = (url, options, receive) => {
  if (url.hostname !== 'images.test') throw new Error('Unexpected fixture host')
  return get(new URL('http://127.0.0.1:' + url.port + url.pathname), options, receive)
}
