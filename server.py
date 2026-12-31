"""
Lightweight local static server with HTTP 206 byte-range support so HTML5
<audio>/<video> seeking (e.g. ./music.mp3 scrubber) works properly in Chrome,
Edge, and Firefox with zero external dependencies.
"""

from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
import mimetypes
import os
import re

mimetypes.add_type('audio/mpeg', '.mp3')
mimetypes.add_type('application/javascript', '.js')
mimetypes.add_type('application/javascript', '.mjs')

RANGE_RE = re.compile(r'^bytes=(\d*)-(\d*)$')


class RangeRequestHandler(SimpleHTTPRequestHandler):
    def send_head(self):
        path = self.translate_path(self.path)
        if os.path.isdir(path):
            return super().send_head()

        try:
            f = open(path, 'rb')
        except OSError:
            self.send_error(404, 'File not found')
            return None

        fs = os.fstat(f.fileno())
        file_len = fs.st_size
        ctype = self.guess_type(path)
        range_header = self.headers.get('Range')

        if not range_header:
            self.send_response(200)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(file_len))
            self.send_header('Accept-Ranges', 'bytes')
            self.send_header('Cache-Control', 'no-store, max-age=0')
            self.send_header('Last-Modified', self.date_time_string(fs.st_mtime))
            self.end_headers()
            self._range = (0, file_len)
            return f

        match = RANGE_RE.match(range_header.strip())
        if not match:
            f.close()
            self.send_error(416, 'Requested Range Not Satisfiable')
            return None

        start_s, end_s = match.groups()
        if start_s == '' and end_s == '':
            f.close()
            self.send_error(416, 'Requested Range Not Satisfiable')
            return None

        if start_s == '':
            suffix = int(end_s)
            start = max(0, file_len - suffix)
            end = file_len - 1
        else:
            start = int(start_s)
            end = int(end_s) if end_s else file_len - 1

        if start >= file_len or start > end:
            f.close()
            self.send_response(416)
            self.send_header('Content-Range', f'bytes */{file_len}')
            self.end_headers()
            return None

        end = min(end, file_len - 1)
        length = end - start + 1

        self.send_response(206)
        self.send_header('Content-Type', ctype)
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Content-Range', f'bytes {start}-{end}/{file_len}')
        self.send_header('Content-Length', str(length))
        self.send_header('Last-Modified', self.date_time_string(fs.st_mtime))
        self.end_headers()

        f.seek(start)
        self._range = (start, length)
        return f

    def copyfile(self, source, outputfile):
        remaining = getattr(self, '_range', (0, None))[1]
        buf_size = 64 * 1024
        try:
            if remaining is None:
                super().copyfile(source, outputfile)
                return
            while remaining > 0:
                chunk = source.read(min(buf_size, remaining))
                if not chunk:
                    break
                outputfile.write(chunk)
                remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass


if __name__ == '__main__':
    port = int(os.environ.get('PORT', '5173'))
    server = ThreadingHTTPServer(('127.0.0.1', port), RangeRequestHandler)
    print(f'Serving 3D Solar System Explorer (HTTP 206 byte-range enabled) at http://127.0.0.1:{port}/')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
