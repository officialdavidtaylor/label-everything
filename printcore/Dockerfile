FROM python:3.13-slim-bookworm@sha256:f0fa218d5b06f9b9235024fa061cde2cb141f726de52134471053d2d9b5324a3
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --only-binary=:all: --require-hashes -r /tmp/requirements.txt
COPY server.py leftovers.py notifications.py /app/
USER 10001:10001
ENTRYPOINT ["python", "-B", "-u", "/app/server.py"]
