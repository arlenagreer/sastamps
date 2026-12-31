# Security Policy

## Reporting Security Vulnerabilities

The San Antonio Philatelic Association takes the security of our website seriously. If you discover a security vulnerability, please follow these steps:

### Do NOT
- Open a public GitHub issue
- Post details on social media
- Exploit the vulnerability

### DO
1. Email security details to: **<loz33@hotmail.com>**
2. Include "SAPA Website Security" in the subject line
3. Provide detailed information:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact
   - Suggested fix (if any)

We will acknowledge your email within 48 hours and provide regular updates on our progress.

## Security Features

Our website implements multiple security layers:

### 1. Content Security Policy (CSP)
- Each page has a CSP `<meta>` tag that lists the outside sources it may load
- Inline scripts are allowed (`'unsafe-inline'`), so escaping output still matters

### 2. Input Validation & Sanitization
- The Worker validates every form field (`worker/src/forms/validate.js`)
- Browser checks are only a convenience
- Text from data files and visitors is escaped before it goes into HTML

### 3. Form Abuse Protection
- Posts from other sites are refused, by checking the request's origin
- Each visitor may send 5 forms in 10 minutes
- Cloudflare Turnstile must confirm that the sender is a person

### 4. Response Headers
Set in `_headers`:
```
Content-Security-Policy: frame-ancestors 'none'
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
```

## Best Practices for Contributors

### When Adding Features
1. **Never trust user input** - Always validate and sanitize
2. **Use prepared statements** - If adding database functionality
3. **Escape output** - Prevent XSS when displaying user content
4. **Check dependencies** - Run `npm audit` before adding packages
5. **Follow least privilege** - Request minimal permissions

### Code Review Security Checklist
- [ ] No hardcoded secrets or API keys
- [ ] Input validation on all user data
- [ ] Output properly escaped
- [ ] No use of `eval()` or similar
- [ ] Dependencies are up-to-date
- [ ] Error messages don't expose sensitive info

### Secure Coding Examples

**Good - Input Validation:**
```javascript
function validateEmail(email) {
  const pattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const sanitized = email.trim().toLowerCase();
  return pattern.test(sanitized) ? sanitized : null;
}
```

**Good - Output Escaping:**
```javascript
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}
```

**Bad - Direct DOM Manipulation:**
```javascript
// NEVER DO THIS
element.innerHTML = userInput; // XSS vulnerability!
```

## Security Maintenance

### Regular Tasks
- **Weekly**: Run `npm audit` to check for vulnerabilities
- **Monthly**: Review and update dependencies
- **Quarterly**: Security header audit
- **Annually**: Full security assessment

### Dependency Management
```bash
# Check for vulnerabilities
npm audit

# Fix automatically where possible
npm audit fix

# Update dependencies safely
npm update
```

## Known Security Considerations

### Static Pages, One Worker
- The pages are static files. Only the Worker handles visitor input
- Contact and RSVP messages are stored in a D1 database for up to 90 days, then deleted

### Third-Party Services
- Cloudflare: hosting, forms and Turnstile
- Font Awesome and Google Fonts: outside files. Font Awesome is pinned with an SRI hash

## Security Headers Configuration

### Testing Headers
```bash
# Local testing
curl -I http://localhost:3000

# Production testing
curl -I https://www.sastamps.org
```

## Incident Response

If a security incident occurs:

1. **Immediate Actions**
   - Assess the scope and impact
   - Implement temporary fixes if needed
   - Document all findings

2. **Communication**
   - Notify affected users if data was compromised
   - Update security advisory
   - Thank the reporter (if applicable)

3. **Resolution**
   - Fix the vulnerability
   - Test thoroughly
   - Deploy updates
   - Post-mortem analysis

## Recognition

We appreciate security researchers who:
- Report vulnerabilities responsibly
- Allow reasonable time for fixes
- Work with us to understand issues

With permission, we will acknowledge security contributors in our:
- Security acknowledgments page
- Newsletter mentions
- Annual reports

## Resources

- [OWASP Top 10](https://owasp.org/www-project-top-ten/)
- [MDN Web Security](https://developer.mozilla.org/en-US/docs/Web/Security)
- [CSP Evaluator](https://csp-evaluator.withgoogle.com/)

---

**Last Updated**: December 2026

For security concerns, contact: **<loz33@hotmail.com>**