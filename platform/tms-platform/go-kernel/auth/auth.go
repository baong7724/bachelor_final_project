// Package auth provides JWT issue/verify and RBAC middleware shared across services.
package auth

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"tms/go-kernel/httpx"
)

type ctxKey int

const claimsKey ctxKey = 0

// Roles, ordered by privilege.
const (
	RoleOperator = "operator"
	RoleAnalyst  = "analyst"
	RoleAdmin    = "admin"
)

var rank = map[string]int{RoleOperator: 1, RoleAnalyst: 2, RoleAdmin: 3}

// Claims is the JWT payload.
type Claims struct {
	UserID string `json:"uid"`
	Email  string `json:"email"`
	Role   string `json:"role"`
	jwt.RegisteredClaims
}

// Issuer signs and verifies tokens with a shared secret.
type Issuer struct {
	secret []byte
	ttl    time.Duration
}

// NewIssuer builds an Issuer.
func NewIssuer(secret string, ttl time.Duration) *Issuer {
	return &Issuer{secret: []byte(secret), ttl: ttl}
}

// Issue signs a token for a user.
func (i *Issuer) Issue(userID, email, role string) (string, error) {
	c := Claims{
		UserID: userID, Email: email, Role: role,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(i.ttl)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
		},
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString(i.secret)
}

// Verify parses and validates a token string.
func (i *Issuer) Verify(token string) (*Claims, error) {
	c := &Claims{}
	_, err := jwt.ParseWithClaims(token, c, func(t *jwt.Token) (any, error) {
		return i.secret, nil
	}, jwt.WithValidMethods([]string{"HS256"}))
	if err != nil {
		return nil, err
	}
	return c, nil
}

// Middleware verifies the Bearer token and stores claims in the request context.
func (i *Issuer) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := r.Header.Get("Authorization")
		token, ok := strings.CutPrefix(h, "Bearer ")
		if !ok {
			httpx.Fail(w, http.StatusUnauthorized, "Thiếu Bearer token")
			return
		}
		c, err := i.Verify(token)
		if err != nil {
			httpx.Fail(w, http.StatusUnauthorized, "Token không hợp lệ")
			return
		}
		ctx := context.WithValue(r.Context(), claimsKey, c)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// RequireRole returns middleware enforcing a minimum role.
func RequireRole(min string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			c := From(r.Context())
			if c == nil || rank[c.Role] < rank[min] {
				httpx.Fail(w, http.StatusForbidden, "Không đủ quyền")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// From extracts claims stored by Middleware.
func From(ctx context.Context) *Claims {
	c, _ := ctx.Value(claimsKey).(*Claims)
	return c
}
