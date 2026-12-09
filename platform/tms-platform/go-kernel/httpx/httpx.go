// Package httpx provides the shared JSON error envelope and helpers.
package httpx

import (
	"encoding/json"
	"net/http"
)

// Error is the shared error envelope returned by every service.
type Error struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// JSON writes v as an HTTP JSON response.
func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// Fail writes a JSON error envelope.
func Fail(w http.ResponseWriter, status int, msg string) {
	JSON(w, status, Error{Code: status, Message: msg})
}

// Decode parses a JSON request body into v, failing with 400 on error.
func Decode(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		Fail(w, http.StatusBadRequest, "JSON không hợp lệ: "+err.Error())
		return false
	}
	return true
}
