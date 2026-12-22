package kube

import (
	"context"
	"encoding/pem"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRemoteClient(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}

		_, _ = w.Write([]byte(`{"ok": true}`))
	}))
	defer srv.Close()
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw})

	var cfg RemoteConfig
	cfg.BearerToken = "secret-token"
	cfg.TLSClientConfig.CAData = ca
	c, err := NewRemote(srv.URL+"/", cfg)
	if err != nil {
		t.Fatal(err)
	}
	var out struct{ OK bool }
	if err := c.Get(context.Background(), "/api", &out); err != nil || !out.OK {
		t.Fatalf("get with token and CA: %v %+v", err, out)
	}

	// Without the CA, the server's certificate must not be trusted.
	cfg.TLSClientConfig.CAData = nil
	c, _ = NewRemote(srv.URL, cfg)
	if err := c.Get(context.Background(), "/api", &out); err == nil {
		t.Fatal("untrusted certificate was accepted")
	}

	cfg.ExecProviderConfig = &ExecConfig{Command: "/bin/evil"}
	if _, err := NewRemote(srv.URL, cfg); !errors.Is(err, ErrUnsupportedAuth) {
		t.Fatalf("exec plugin outside the allow list: want ErrUnsupportedAuth, got %v", err)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

type failingClose struct {
	io.Reader
	err error
}

func (b failingClose) Close() error { return b.err }

func TestResponseCloseError(t *testing.T) {
	closeErr := errors.New("close failed")
	transport := roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       failingClose{Reader: strings.NewReader(`{"ok":true}`), err: closeErr},
			Header:     make(http.Header),
		}, nil
	})
	client := &Client{baseURL: "https://example.test", http: &http.Client{Transport: transport}}
	var out struct{ OK bool }
	if err := client.Get(context.Background(), "/api", &out); !errors.Is(err, closeErr) {
		t.Fatalf("Get error = %v, want close error", err)
	}
}
