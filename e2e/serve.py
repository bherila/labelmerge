"""Serve the built site on loopback. As in production, a path that is not a file gets the app."""
import http.server
import os
import sys


class Handler(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        name = self.path.split('?')[0].rsplit('/', 1)[-1]
        if '.' not in name and not os.path.exists(self.translate_path(self.path)):
            self.path = '/index.html'
        return super().send_head()


os.chdir(sys.argv[2])
http.server.ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), Handler).serve_forever()
