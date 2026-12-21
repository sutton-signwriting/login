// Include corrections without submitting the credential form.
document.getElementById("translate-retry").addEventListener("formdata", event => {
  event.formData.set("retryEmail", document.getElementById("email").value);
});
