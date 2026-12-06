"""Publish the current head of each durable printer queue as a retained MQTT hint."""
import json
import logging
import os
import threading
from pathlib import Path

from paho.mqtt import client as mqtt


class JobNotifications:
    def __init__(self, queue, printers, changed):
        self.queue = queue
        self.printers = printers
        self.changed = changed
        self.session = 0
        self.client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, protocol=mqtt.MQTTv5)
        self.client.username_pw_set(os.environ["LABEL_MQTT_USER"],
                                    Path(os.environ["LABEL_MQTT_PASSWORD_FILE"]).read_text().strip())
        self.client.on_connect = self.connected
        self.client.max_queued_messages_set(1)

    def connected(self, _client, _userdata, _flags, reason, _properties):
        if reason.is_failure:
            logging.error("MQTT connection refused: %s", reason)
            return
        self.session += 1
        logging.info("MQTT publisher connected")
        self.changed.set()

    def start(self):
        self.client.connect_async(os.environ["LABEL_MQTT_HOST"], int(os.getenv("LABEL_MQTT_PORT", "1883")))
        self.client.loop_start()
        threading.Thread(target=self.publish, daemon=True).start()

    def publish(self):
        session = 0
        published = {}
        while True:
            self.changed.wait()
            self.changed.clear()
            if not self.client.is_connected():
                continue  # The next successful connection rebuilds all retained hints.
            if session != self.session:
                session = self.session
                published.clear()
            try:
                heads = self.queue.ready_jobs()
                for printer in sorted(self.printers):
                    job = heads.get(printer)
                    if printer in published and published[printer] == job:
                        continue
                    message = json.dumps({"jobId": job}) if job else b""
                    receipt = self.client.publish(f"label-everything/v1/printers/{printer}/ready", message,
                                                  qos=1, retain=True)
                    receipt.wait_for_publish(timeout=5)
                    if not receipt.is_published():
                        raise TimeoutError("MQTT acknowledgement timed out")
                    published[printer] = job
            except Exception:
                logging.exception("Retrying print queue notifications")
                # Avoid a tight loop during broker or database outages.
                threading.Event().wait(5)
                self.changed.set()
