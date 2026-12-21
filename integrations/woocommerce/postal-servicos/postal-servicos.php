<?php
/**
 * Plugin Name: Postal Serviços — Frete no Checkout
 * Description: Cota fretes nacionais pela Postal Serviços. Piloto: até três volumes por pacote WooCommerce, um volume por unidade física.
 * Version: 0.1.0
 * Requires PHP: 7.4
 * Requires at least: 6.0
 * Requires Plugins: woocommerce
 * License: MIT
 */
defined('ABSPATH') || exit;

add_action('woocommerce_shipping_init', function () {
    if (!class_exists('WC_Shipping_Method') || class_exists('WC_Postal_Servicos')) { return; }
    class WC_Postal_Servicos extends WC_Shipping_Method {
        public function __construct($instance_id = 0) {
            $this->id = 'postal_servicos';
            $this->instance_id = absint($instance_id);
            $this->method_title = 'Postal Serviços';
            $this->method_description = 'Piloto nacional em BRL. Um volume por unidade física, até 3 volumes e 30 kg por pacote WooCommerce. Informe peso e dimensões dos produtos já embalados. A cotação não emite etiqueta nem debita saldo Postal.';
            $this->supports = array('shipping-zones', 'instance-settings', 'instance-settings-modal');
            $this->instance_form_fields = array(
                'enabled' => array('title' => 'Ativar', 'type' => 'checkbox', 'label' => 'Oferecer Postal Serviços nesta zona', 'default' => 'no'),
                'endpoint' => array('title' => 'URL de cotação Postal', 'type' => 'text', 'description' => 'Copie a URL gerada em Postal Balcão → Integrações → Frete Postal no checkout.'),
                'api_key' => array('title' => 'Chave exclusiva da loja', 'type' => 'password', 'description' => 'Use somente a chave de cotação da loja. Nunca informe a credencial ConectEnvios.'),
                'packaging_kg' => array('title' => 'Peso da embalagem por unidade (kg)', 'type' => 'decimal', 'default' => '0', 'description' => 'Some a embalagem se o peso cadastrado no produto ainda não a inclui.')
            );
            $this->init_settings();
            $this->enabled = $this->get_option('enabled', 'no');
            $this->title = 'Postal Serviços';
            $this->tax_status = 'none'; // O servidor Postal já retorna o preço final do frete.
            add_action('woocommerce_update_options_shipping_' . $this->id, array($this, 'process_admin_options'));
        }

        public function calculate_shipping($package = array()) {
            if ($this->enabled !== 'yes' || get_woocommerce_currency() !== 'BRL' || ($package['destination']['country'] ?? '') !== 'BR') { return; }
            $endpoint = trim((string) $this->get_option('endpoint'));
            $key = trim((string) $this->get_option('api_key'));
            // Fixed Postal gateway origins; credentials must never be sent to an arbitrary server.
            $parts = wp_parse_url($endpoint);
            if (!$parts || ($parts['scheme'] ?? '') !== 'https' ||
                !in_array(strtolower($parts['host'] ?? ''), array('postal-balcao-production.up.railway.app', 'sistema.postalservicos.com.br'), true) ||
                isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment']) ||
                (isset($parts['port']) && $parts['port'] !== 443) ||
                !preg_match('~^/api/integrations/v1/checkout/[a-f0-9-]{36}/rates$~i', $parts['path'] ?? '') ||
                !preg_match('/^[a-f0-9]{64}$/', $key)) { return; }
            $cep = preg_replace('/\D/', '', (string) ($package['destination']['postcode'] ?? ''));
            if (strlen($cep) !== 8) { return; }
            $packaging = (float) wc_format_decimal($this->get_option('packaging_kg', '0'));
            if (!is_finite($packaging) || $packaging < 0) { return; }
            $volumes = array();
            foreach (($package['contents'] ?? array()) as $item) {
                $product = $item['data'] ?? null;
                if (!$product || !$product->needs_shipping()) { continue; }
                $quantity = (int) ($item['quantity'] ?? 0);
                if ($quantity < 1 || $quantity != ($item['quantity'] ?? 0) || count($volumes) + $quantity > 3) { return; }
                $product_weight = (float) wc_get_weight($product->get_weight(), 'kg');
                if (!is_finite($product_weight) || $product_weight <= 0) { return; }
                $weight = $product_weight + $packaging;
                $length = (float) wc_get_dimension($product->get_length(), 'cm');
                $width = (float) wc_get_dimension($product->get_width(), 'cm');
                $height = (float) wc_get_dimension($product->get_height(), 'cm');
                if (!is_finite($weight) || !is_finite($length) || !is_finite($width) || !is_finite($height) || $weight <= 0 || $length <= 0 || $width <= 0 || $height <= 0) { return; }
                $value = ((float) ($item['line_total'] ?? 0) + (float) ($item['line_tax'] ?? 0)) / $quantity;
                if (!is_finite($value) || $value < 0) { return; }
                for ($i = 0; $i < $quantity; $i++) {
                    $volumes[] = array('peso' => $weight, 'comprimento' => $length, 'largura' => $width, 'altura' => $height, 'vlDeclarado' => round($value, 2));
                }
            }
            if (!$volumes) { return; }
            $response = wp_safe_remote_post($endpoint, array(
                'timeout' => 15, 'redirection' => 0, 'limit_response_size' => 65536,
                'headers' => array('Authorization' => 'Bearer ' . $key, 'Content-Type' => 'application/json', 'Accept' => 'application/json'),
                'body' => wp_json_encode(array('country' => 'BR', 'currency' => 'BRL', 'cepDestino' => $cep, 'volumes' => $volumes))
            ));
            if (is_wp_error($response) || wp_remote_retrieve_response_code($response) !== 200) { return; }
            $result = json_decode(wp_remote_retrieve_body($response), true);
            if (!is_array($result) || ($result['currency'] ?? '') !== 'BRL' || ($result['brand'] ?? '') !== 'Postal Serviços' || !is_array($result['rates'] ?? null)) { return; }
            foreach (array_slice($result['rates'], 0, 20) as $rate) {
                if (!is_array($rate) || !is_int($rate['amount'] ?? null) || $rate['amount'] <= 0 ||
                    ($rate['currency'] ?? '') !== 'BRL' || !preg_match('/^[a-f0-9]{24}$/', $rate['id'] ?? '') ||
                    !is_int($rate['deadlineDays'] ?? null) || $rate['deadlineDays'] < 1 ||
                    strpos($rate['name'] ?? '', 'Postal Serviços — ') !== 0) { continue; }
                $label = sanitize_text_field($rate['name']) . ' · prazo de ' . $rate['deadlineDays'] . ' dias úteis após postagem';
                $this->add_rate(array(
                    'id' => $this->get_rate_id($rate['id']), 'label' => $label,
                    'cost' => $rate['amount'] / 100, 'taxes' => false, 'package' => $package,
                    'meta_data' => array('_postal_rate_id' => $rate['id'], '_postal_deadline_days' => $rate['deadlineDays'])
                ));
            }
        }
    }
});
add_filter('woocommerce_shipping_methods', function ($methods) {
    $methods['postal_servicos'] = 'WC_Postal_Servicos';
    return $methods;
});
