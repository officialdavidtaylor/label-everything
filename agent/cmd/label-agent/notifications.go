package main

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"log"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	mqtt "github.com/eclipse/paho.mqtt.golang"
)

var printerID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

func subscribe(agentID string) (mqtt.Client, <-chan string, error) {
	address, err := url.Parse(os.Getenv("LABEL_MQTT_URL"))
	if err != nil || address.Scheme != "ssl" || address.Hostname() == "" || address.Port() == "" || address.User != nil {
		return nil, nil, errors.New("LABEL_MQTT_URL must be an ssl:// broker address with a port")
	}
	printer := os.Getenv("LABEL_PRINTER_ID")
	user := os.Getenv("LABEL_MQTT_USER")
	password, err := os.ReadFile(os.Getenv("LABEL_MQTT_PASSWORD_FILE"))
	if err != nil {
		return nil, nil, err
	}
	if !printerID.MatchString(printer) || user == "" || strings.TrimSpace(string(password)) == "" {
		return nil, nil, errors.New("missing MQTT printer ID or broker credentials")
	}
	notifications := make(chan string, 1)
	topic := "label-everything/v1/printers/" + printer + "/ready"
	options := mqtt.NewClientOptions().AddBroker(address.String()).SetClientID("label-" + agentID)
	options.SetUsername(user).SetPassword(strings.TrimSpace(string(password)))
	options.SetTLSConfig(&tls.Config{MinVersion: tls.VersionTLS12, ServerName: address.Hostname()})
	options.SetConnectRetry(true).SetConnectRetryInterval(5 * time.Second)
	options.SetConnectionLostHandler(func(_ mqtt.Client, err error) { log.Printf("MQTT connection lost: %v", err) })
	options.SetDefaultPublishHandler(func(_ mqtt.Client, message mqtt.Message) {
		if message.Topic() != topic || len(message.Payload()) > 128 {
			return
		}
		var event struct {
			Job string `json:"jobId"`
		}
		if json.Unmarshal(message.Payload(), &event) != nil || !jobID.MatchString(event.Job) {
			return // A zero-length payload clears the retained broker notification.
		}
		// Only the newest queue-head notification can still refer to claimable work.
		select {
		case <-notifications:
		default:
		}
		notifications <- event.Job
	})
	options.SetOnConnectHandler(func(client mqtt.Client) {
		token := client.Subscribe(topic, 1, nil)
		if !token.WaitTimeout(5*time.Second) || token.Error() != nil {
			log.Fatalf("could not subscribe to MQTT topic %s: %v", topic, token.Error())
		}
		if subscribed, ok := token.(*mqtt.SubscribeToken); !ok || subscribed.Result()[topic] != 1 {
			log.Fatalf("broker did not grant QoS 1 on %s", topic)
		}
		log.Printf("MQTT subscribed to %s", topic)
	})
	client := mqtt.NewClient(options)
	client.Connect()
	return client, notifications, nil
}
