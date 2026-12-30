package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNormalizeOpenAIBaseURL(t *testing.T) {
	cases := []struct {
		name     string
		raw      string
		fallback string
		want     string
	}{
		{name: "empty uses fallback", raw: "", fallback: defaultLiteLLMBaseURL, want: "https://gateway.jclee.me/v1"},
		{name: "slash-only uses fallback", raw: "///", fallback: defaultLiteLLMBaseURL, want: "https://gateway.jclee.me/v1"},
		{name: "adds v1 when omitted", raw: "https://gateway.jclee.me", fallback: defaultLiteLLMBaseURL, want: "https://gateway.jclee.me/v1"},
		{name: "trims trailing slashes and adds v1", raw: "https://gateway.jclee.me///", fallback: defaultLiteLLMBaseURL, want: "https://gateway.jclee.me/v1"},
		{name: "keeps existing v1", raw: "https://gateway.jclee.me/v1/", fallback: defaultLiteLLMBaseURL, want: "https://gateway.jclee.me/v1"},
		{name: "keeps custom version segment", raw: "https://proxy.example.com/v2beta", fallback: defaultOpenAIBaseURL, want: "https://proxy.example.com/v2beta"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := normalizeOpenAIBaseURL(tc.raw, tc.fallback); got != tc.want {
				t.Fatalf("normalizeOpenAIBaseURL(%q, %q) = %q, want %q", tc.raw, tc.fallback, got, tc.want)
			}
		})
	}
}

func TestLiteLLMProviderComplete(t *testing.T) {
	var gotPath string
	var gotAuth string
	var gotModel string
	var gotPrompt string
	var gotReasoningEffort string

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		var payload struct {
			Model           string `json:"model"`
			ReasoningEffort string `json:"reasoning_effort"`
			Messages        []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("decode request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		gotModel = payload.Model
		gotReasoningEffort = payload.ReasoningEffort
		if len(payload.Messages) > 0 {
			gotPrompt = payload.Messages[0].Content
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"optimized summary"}}]}`))
	}))
	defer server.Close()

	t.Setenv("LITELLM_BASE_URL", server.URL)
	t.Setenv("LITELLM_API_KEY", "sk-test-virtual")
	t.Setenv("LITELLM_MODEL", "")

	provider := newLiteLLMProvider()
	if provider.Name() != "litellm" {
		t.Fatalf("Name() = %q, want litellm", provider.Name())
	}

	got, err := provider.Complete("optimize this")
	if err != nil {
		t.Fatalf("Complete() error: %v", err)
	}
	if got != "optimized summary" {
		t.Fatalf("Complete() = %q, want %q", got, "optimized summary")
	}
	if gotPath != "/v1/chat/completions" {
		t.Fatalf("path = %q, want /v1/chat/completions", gotPath)
	}
	if gotAuth != "Bearer sk-test-virtual" {
		t.Fatalf("auth = %q, want Bearer sk-test-virtual", gotAuth)
	}
	if gotModel != "gemini-helium" {
		t.Fatalf("model = %q, want gemini-helium", gotModel)
	}
	if gotReasoningEffort != "low" {
		t.Fatalf("reasoning_effort = %q, want low", gotReasoningEffort)
	}
	if gotPrompt != "optimize this" {
		t.Fatalf("prompt = %q, want optimize this", gotPrompt)
	}
}

func TestOpenAIProviderCustomBaseURLAndErrorResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			t.Errorf("path = %q, want /v1/chat/completions", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"message":"invalid model"}}`))
	}))
	defer server.Close()

	t.Setenv("OPENAI_BASE_URL", server.URL)
	t.Setenv("OPENAI_API_KEY", "sk-openai-test")
	t.Setenv("OPENAI_MODEL", "custom-model")

	provider := newOpenAIProvider()
	if provider.Name() != "openai" {
		t.Fatalf("Name() = %q, want openai", provider.Name())
	}

	_, err := provider.Complete("hello")
	if err == nil || !strings.Contains(err.Error(), "openai API error (400): invalid model") {
		t.Fatalf("expected openai API error (400), got %v", err)
	}
}

func TestLiteLLMProviderDetailErrorRedactionAndEmptyChoices(t *testing.T) {
	mode := "detail"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if mode == "detail" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"detail":"bad key sk-secret-virtual Bearer tok_999"}`))
			return
		}
		if mode == "blank" {
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"   "}}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"choices":[]}`))
	}))
	defer server.Close()

	t.Setenv("LITELLM_BASE_URL", server.URL)
	t.Setenv("LITELLM_API_KEY", "sk-secret-virtual")
	t.Setenv("LITELLM_MODEL", "")

	provider := newLiteLLMProvider()
	_, err := provider.Complete("hello")
	if err == nil || !strings.Contains(err.Error(), "litellm API error (401):") {
		t.Fatalf("expected litellm API error (401), got %v", err)
	}
	if strings.Contains(err.Error(), "sk-secret-virtual") || strings.Contains(err.Error(), "tok_999") {
		t.Fatalf("expected secrets redacted, got %v", err)
	}

	mode = "empty"
	_, err = provider.Complete("hello")
	if err == nil || !strings.Contains(err.Error(), "no choices in litellm response") {
		t.Fatalf("expected no choices error, got %v", err)
	}

	mode = "blank"
	_, err = provider.Complete("hello")
	if err == nil || !strings.Contains(err.Error(), "empty content in litellm response") {
		t.Fatalf("expected empty content error, got %v", err)
	}
}
