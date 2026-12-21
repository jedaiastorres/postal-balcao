<?php
// Functional contract harness. No real WordPress, buyer, payment or provider call.
define('ABSPATH', __DIR__);
$actions = array(); $calls = array(); $responses = array();
function add_action($name, $handler) { global $actions; $actions[$name] = $handler; }
function add_filter($name, $handler) {}
function absint($value) { return abs((int) $value); }
function get_woocommerce_currency() { return $GLOBALS['currency'] ?? 'BRL'; }
function wc_format_decimal($value) { return str_replace(',', '.', (string) $value); }
function wc_get_weight($value, $unit) { return (float) $value; }
function wc_get_dimension($value, $unit) { return (float) $value; }
function wp_parse_url($url) { return parse_url($url); }
function wp_json_encode($value) { return json_encode($value); }
function is_wp_error($response) { return $response === false; }
function wp_remote_retrieve_response_code($response) { return $response['status']; }
function wp_remote_retrieve_body($response) { return $response['body']; }
function sanitize_text_field($value) { return strip_tags($value); }
function wp_safe_remote_post($url, $options) { global $calls, $responses; $calls[] = array($url, $options); return array_shift($responses); }
class WC_Shipping_Method {
    public $id, $instance_id, $method_title, $method_description, $supports, $instance_form_fields, $enabled, $title, $tax_status;
    public $options = array(); public $rates = array();
    function init_settings() {}
    function get_option($key, $default = '') { return $this->options[$key] ?? $default; }
    function get_rate_id($id) { return $this->id . ':' . $this->instance_id . ':' . $id; }
    function add_rate($rate) { $this->rates[] = $rate; }
}
class Product {
    public $weight = 1;
    function needs_shipping() { return true; }
    function get_weight() { return $this->weight; }
    function get_length() { return 25; }
    function get_width() { return 20; }
    function get_height() { return 10; }
}
function check($condition, $message) { if (!$condition) { throw new Exception($message); } }
require __DIR__ . '/../integrations/woocommerce/postal-servicos/postal-servicos.php';
$actions['woocommerce_shipping_init']();
$method = new WC_Postal_Servicos(5);
check($method->enabled === 'no', 'must default disabled');
$method->enabled = 'yes';
$method->options = array('endpoint' => 'https://postal-balcao-production.up.railway.app/api/integrations/v1/checkout/11111111-1111-4111-8111-111111111111/rates', 'api_key' => str_repeat('a', 64));
$product = new Product();
$package = array('destination' => array('country' => 'BR', 'postcode' => '01001-000'), 'contents' => array(array('data' => $product, 'quantity' => 2, 'line_total' => 100, 'line_tax' => 0)));
$good = array('id' => str_repeat('b', 24), 'name' => 'Postal Serviços — PAC (Correios)', 'amount' => 2399, 'currency' => 'BRL', 'deadlineDays' => 5);
$responses[] = array('status' => 200, 'body' => json_encode(array('brand' => 'Postal Serviços', 'currency' => 'BRL', 'rates' => array($good, array_merge($good, array('amount' => 0))))));
$method->calculate_shipping($package);
check(count($calls) === 1 && count($method->rates) === 1, 'one call and one valid rate');
check($method->rates[0]['cost'] === 23.99, 'integer cents must become BRL once');
check(strpos($method->rates[0]['label'], 'Postal Serviços') === 0, 'Postal branding required');
$payload = json_decode($calls[0][1]['body'], true);
check(count($payload['volumes']) === 2 && $payload['volumes'][0]['vlDeclarado'] === 50, 'one parcel per physical unit and declared amount apportioned');
check(!isset($payload['cepOrigem']) && !isset($payload['name']), 'origin and buyer identity must not come from checkout');
check($calls[0][1]['redirection'] === 0, 'credential redirects prohibited');
$responses[] = array('status' => 502, 'body' => '{}'); $method->rates = array();
$method->calculate_shipping($package); check(count($method->rates) === 0, 'provider failure must not offer free fallback');
$product->weight = 0; $method->calculate_shipping($package); check(count($calls) === 2, 'missing product weight must not call'); $product->weight = 1;
$package['contents'][0]['quantity'] = 4; $method->calculate_shipping($package); check(count($calls) === 2, 'oversized cart must not call'); $package['contents'][0]['quantity'] = 2;
$method->options['endpoint'] = 'https://attacker.example/api/integrations/v1/checkout/11111111-1111-4111-8111-111111111111/rates';
$method->calculate_shipping($package); check(count($calls) === 2, 'no credentials to arbitrary server');
echo "WooCommerce plugin contract: PASS\n";
