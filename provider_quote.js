"use strict";

// API REST v1 da ConectEnvios: valor em reais por volume, independente
// dos itens da declaração fiscal. Zero mantém a cotação sem adicional.
function normalizeDeclaredValue(raw) {
  const value = Number(raw ?? 0);
  const cents = Math.round(value * 100);
  if (!["string","number"].includes(typeof (raw ?? 0)) ||
      !Number.isSafeInteger(cents) || value < 0 || Math.abs(value * 100 - cents) > 1e-6)
    throw Object.assign(new Error("Valor declarado inválido. Informe reais com até duas casas decimais."), {status:400});
  return cents / 100;
}

function declaredExtra(raw) {
  const amount = normalizeDeclaredValue(raw);
  return amount > 0 ? {extra_declared_value:amount} : {};
}

function quoteBody(from, to, volume) {
  return JSON.stringify({
    type:"box", weight:volume.weightGrams, width:volume.width,
    height:volume.height, length:volume.length,
    cep_from:from, cep_to:to, addr_from_cep:from, addr_to_cep:to,
    ...declaredExtra(volume.declaredValue)
  });
}

function whiteLabelVolume(args) {
  return {weightGrams:args.weight, width:args.width, height:args.height,
    length:args.length, declaredValue:args.declaredValue};
}

module.exports = {normalizeDeclaredValue, declaredExtra, quoteBody, whiteLabelVolume};
