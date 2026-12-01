/* The original input remains the form control, including its value and autofill identity. */
class BeSharePassword extends HTMLElement {
  connectedCallback() {
    if (this.querySelector('button')) return
    const input = this.querySelector('input[type="password"]')
    if (!input) return

    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'bs-password-toggle'
    button.setAttribute('aria-controls', input.id)
    const label = input.labels[0]
    if (label?.id) button.setAttribute('aria-describedby', label.id)
    button.addEventListener('click', () => this.setVisible(input.type === 'password'))
    this.append(button)
    this.setVisible(false)
  }

  setVisible(visible) {
    const input = this.querySelector('input')
    const button = this.querySelector('button')
    if (!input || !button) return
    input.type = visible ? 'text' : 'password'
    button.textContent = visible ? 'Sembunyi' : 'Lihat'
    const name = this.dataset.secretName || 'kata laluan'
    button.setAttribute('aria-label', (visible ? 'Sembunyikan ' : 'Lihat ') + name)
  }
}

customElements.define('bs-password', BeSharePassword)

function hidePasswords(container) {
  for (const field of container.querySelectorAll('bs-password')) field.setVisible(false)
}

document.addEventListener('reset', event => hidePasswords(event.target))
document.addEventListener('submit', event => hidePasswords(event.target), true)
window.addEventListener('pagehide', () => hidePasswords(document))
