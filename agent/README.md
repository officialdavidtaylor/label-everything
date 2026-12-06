# Printer agent

The Go agent subscribes to its printer's retained MQTT hint, claims jobs over
HTTPS, and records the outcome from CUPS. For each label copy it checkpoints
the individual CUPS submission and waits for output confirmation. Its journal
lets it resume after restart.

Run `make -C agent test` to exercise the state machine with a simulated printer,
or `make -C agent build` for a native binary. See the
[deployment guide](../docs/siri-deployment.md#deploy-the-agent) for Raspberry Pi,
CUPS, MQTT and systemd setup.
