import 'dotenv/config';
import mongoose from 'mongoose';
import { pathToFileURL } from 'url';
import { connectDB, AutomationFlow, WhatsappPhoneNumber } from '../models/index.js';
import automationCache from '../utils/automation-cache.js';

export const FIVE_STAR_FLOW_NAME = 'Five Star WhatsApp Order Booking (No-AI)';

function conn(id, source, target, sourceHandle = 'src', targetHandle = 'tgt') {
  return { id, source, target, sourceHandle, targetHandle };
}

export function buildFiveStarOrderFlow(phoneDoc) {
  if (!phoneDoc || !phoneDoc._id || !phoneDoc.user_id) {
    throw new Error('Valid WhatsappPhoneNumber document with _id and user_id is required');
  }

  const phoneMongoId = phoneDoc._id.toString();
  const userId = phoneDoc.user_id?._id ? phoneDoc.user_id._id : phoneDoc.user_id;

  const nodes = [
    {
      id: 'trigger_greeting',
      type: 'trigger',
      name: 'Greeting / Order Trigger',
      position: { x: 50, y: 200 },
      parameters: {
        event_type: 'message_received',
        triggerType: 'on exact match',
        keywords: ['hi', 'hello', 'hlo', 'hii', 'hey', 'order', 'menu']
      }
    },
    {
      id: 'filter_fivestar_phone',
      type: 'filter',
      name: 'Five Star Phone Guard',
      position: { x: 250, y: 200 },
      parameters: {
        label: 'Five Star Phone Filter',
        description: `Restricts flow strictly to phone ${phoneDoc.display_phone_number || phoneMongoId}`,
        filter_condition: {
          field: 'whatsappPhoneNumberId',
          operator: 'equals',
          value: phoneMongoId
        }
      }
    },
    {
      id: 'custom_check_store',
      type: 'custom',
      name: 'Fetch Live POS Store & Menu',
      position: { x: 450, y: 200 },
      parameters: {
        label: 'Check Five Star Store & Menu',
        description: 'Fetches live store status, all categories, and items from POS API',
        custom_logic: 'fivestar_check_store',
        parameters: {}
      }
    },
    {
      id: 'cond_store_open',
      type: 'condition',
      name: 'Is Store Open?',
      position: { x: 650, y: 200 },
      parameters: {
        conditions: [
          {
            id: 'store_open_true',
            field: 'is_store_open',
            operator: 'equals',
            value: true,
            sourceHandle: 'h_store_open'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_store_closed',
      type: 'send_message',
      name: 'Send Store Closed Message',
      position: { x: 650, y: 40 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message:
          '🍗 *Five Star Chicken — Nelamangala*\n\n🔴 {{store_status_text}}\n{{store_status_message}}\n\nPlease message us again during store hours!',
        message_template:
          '🍗 *Five Star Chicken — Nelamangala*\n\n🔴 {{store_status_text}}\n{{store_status_message}}\n\nPlease message us again during store hours!'
      }
    },
    {
      id: 'msg_welcome',
      type: 'send_message',
      name: 'Welcome Mode Buttons',
      position: { x: 850, y: 200 },
      parameters: {
        nodeType: 'button_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'button',
        message:
          '🍗 *Welcome to Five Star Chicken — Nelamangala!*\n\nExplore all {{total_categories}} menu categories ({{total_items}} items available now), see Chef\'s Specials, or track an existing paid order:',
        message_template:
          '🍗 *Welcome to Five Star Chicken — Nelamangala!*\n\nExplore all {{total_categories}} menu categories ({{total_items}} items available now), see Chef\'s Specials, or track an existing paid order:',
        buttons: [
          { text: 'Browse Full Menu', value: 'mode_menu' },
          { text: "Chef's Specials", value: 'mode_recs' },
          { text: 'Track My Order', value: 'mode_track' }
        ],
        button_params: [
          { id: 'mode_menu', title: 'Browse Full Menu' },
          { id: 'mode_recs', title: "Chef's Specials" },
          { id: 'mode_track', title: 'Track My Order' }
        ]
      }
    },
    {
      id: 'wait_mode',
      type: 'wait_for_reply',
      name: 'Wait for Mode Choice',
      position: { x: 1050, y: 200 },
      parameters: {
        variable_name: 'menu_choice',
        timeout_hours: 2
      }
    },
    {
      id: 'cond_mode',
      type: 'condition',
      name: 'Route Mode Choice',
      position: { x: 1250, y: 200 },
      parameters: {
        conditions: [
          {
            id: 'c_mode_track',
            field: 'menu_choice_id',
            operator: 'equals',
            value: 'mode_track',
            sourceHandle: 'h_mode_track'
          },
          {
            id: 'c_mode_recs',
            field: 'menu_choice_id',
            operator: 'equals',
            value: 'mode_recs',
            sourceHandle: 'h_mode_recs'
          },
          {
            id: 'c_mode_menu',
            field: 'menu_choice_id',
            operator: 'equals',
            value: 'mode_menu',
            sourceHandle: 'h_mode_menu'
          }
        ],
        no_match_handle: 'no_match'
      }
    },

    // ---- Track Paid Order Path ----
    {
      id: 'api_track_order',
      type: 'api',
      name: 'Fetch Order Status',
      position: { x: 1450, y: 20 },
      parameters: {
        url: 'https://fivestarnelamangala.in/dashboard/api.php?action=order_status&phone={{senderNumber}}',
        method: 'GET',
        headers: {},
        response_mapping: [
          { response_path: 'ok', variable_name: 'track_ok' },
          { response_path: 'order_number', variable_name: 'track_order_number' },
          { response_path: 'status', variable_name: 'track_status' },
          { response_path: 'total', variable_name: 'track_total' },
          { response_path: 'bill_url', variable_name: 'track_bill_url' },
          { response_path: 'message', variable_name: 'track_message' }
        ]
      }
    },
    {
      id: 'cond_track_found',
      type: 'condition',
      name: 'Order Found?',
      position: { x: 1650, y: 20 },
      parameters: {
        conditions: [
          {
            id: 'c_track_ok',
            field: 'track_ok',
            operator: 'equals',
            value: true,
            sourceHandle: 'h_track_ok'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_track_found',
      type: 'send_message',
      name: 'Send Order Status',
      position: { x: 1850, y: -20 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message:
          '📦 *Order Status — Five Star Chicken*\n\n*Order #:* {{track_order_number}}\n*Status:* {{track_status}}\n*Total:* ₹{{track_total}}\n*Live Bill:* https://fivestarnelamangala.in{{track_bill_url}}',
        message_template:
          '📦 *Order Status — Five Star Chicken*\n\n*Order #:* {{track_order_number}}\n*Status:* {{track_status}}\n*Total:* ₹{{track_total}}\n*Live Bill:* https://fivestarnelamangala.in{{track_bill_url}}'
      }
    },
    {
      id: 'msg_track_not_found',
      type: 'send_message',
      name: 'Send Order Not Found',
      position: { x: 1850, y: 80 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message: 'ℹ️ {{track_message}}',
        message_template: 'ℹ️ {{track_message}}'
      }
    },

    // ---- Chef's Recommendations Showcase ----
    {
      id: 'custom_load_recs',
      type: 'custom',
      name: "Load Chef's Specials",
      position: { x: 1450, y: 220 },
      parameters: {
        label: "Load Chef's Recommendations",
        description: 'Selects bestsellers/recommended signature items and resolves photo preview',
        custom_logic: 'fivestar_load_recommendations',
        parameters: {}
      }
    },
    {
      id: 'cond_recs_photo',
      type: 'condition',
      name: 'Has Recommendation Photo?',
      position: { x: 1650, y: 220 },
      parameters: {
        conditions: [
          {
            id: 'c_recs_img',
            field: 'recs_preview_image',
            operator: 'is_not_empty',
            value: true,
            sourceHandle: 'h_has_recs_photo'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_recs_photo',
      type: 'send_message',
      name: 'Send Recommendation Photo',
      position: { x: 1850, y: 180 },
      parameters: {
        nodeType: 'media_message',
        continue_on_error: true,
        recipient: '{{senderNumber}}',
        media_url: '{{recs_preview_image}}',
        message: '{{recs_preview_caption}}',
        message_template: '{{recs_preview_caption}}'
      }
    },
    {
      id: 'msg_recs_list',
      type: 'send_message',
      name: 'Send Recommendations List',
      position: { x: 2050, y: 220 },
      parameters: {
        nodeType: 'list_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'list',
        message_template:
          '⭐ *Chef\'s Recommended Picks — Five Star Chicken*\n\nTap *Choose Special* below to order any recommended dish (or browse all categories):',
        list_params: {
          header: "Chef's Specials",
          body: '⭐ Tap "Choose Special" below to view & order our top recommendations:',
          footer: 'Fresh & Crispy • Nelamangala',
          buttonTitle: 'Choose Special',
          sectionTitle: 'Recommended For You',
          dynamic_items_path: 'dynamic_list_items',
          title_field: 'title',
          description_field: 'description',
          id_field: 'id'
        }
      }
    },

    // ---- Dynamic Category Browser (All 11 Categories, Paginated) ----
    {
      id: 'custom_load_categories',
      type: 'custom',
      name: 'Load Categories Page',
      position: { x: 1450, y: 420 },
      parameters: {
        label: 'Load Menu Categories',
        description: 'Loads paginated list of all active categories',
        custom_logic: 'fivestar_load_categories',
        parameters: { reset: true }
      }
    },
    {
      id: 'custom_load_categories_next',
      type: 'custom',
      name: 'Next Categories Page',
      position: { x: 1450, y: 540 },
      parameters: {
        label: 'Next Categories Page',
        description: 'Advances category pagination',
        custom_logic: 'fivestar_load_categories',
        parameters: { page_action: 'next' }
      }
    },
    {
      id: 'custom_load_categories_prev',
      type: 'custom',
      name: 'Prev Categories Page',
      position: { x: 1450, y: 650 },
      parameters: {
        label: 'Prev Categories Page',
        description: 'Goes back to previous categories page',
        custom_logic: 'fivestar_load_categories',
        parameters: { page_action: 'prev' }
      }
    },
    {
      id: 'msg_categories_list',
      type: 'send_message',
      name: 'Send All Menu Categories List',
      position: { x: 1680, y: 420 },
      parameters: {
        nodeType: 'list_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'list',
        message_template: '🍽️ *Five Star Full Menu* — Pick a category below:',
        list_params: {
          header: 'Five Star Full Menu',
          body: 'Browse all {{total_categories}} categories ({{total_items}} dishes in stock). Tap "Browse Menu" below:',
          footer: 'Fresh & Crispy • Nelamangala',
          buttonTitle: 'Browse Menu',
          sectionTitle: 'Menu Categories',
          dynamic_items_path: 'dynamic_list_items',
          title_field: 'title',
          description_field: 'description',
          id_field: 'id'
        }
      }
    },
    {
      id: 'wait_cat',
      type: 'wait_for_reply',
      name: 'Wait for Category Choice',
      position: { x: 1880, y: 420 },
      parameters: {
        variable_name: 'selected_category',
        timeout_hours: 2
      }
    },
    {
      id: 'cond_cat_choice',
      type: 'condition',
      name: 'Route Category Choice',
      position: { x: 2080, y: 420 },
      parameters: {
        conditions: [
          {
            id: 'c_cat_recs',
            field: 'selected_category_id',
            operator: 'equals',
            value: 'cat_recs',
            sourceHandle: 'h_cat_recs'
          },
          {
            id: 'c_cat_next',
            field: 'selected_category_id',
            operator: 'equals',
            value: 'cat_page_next',
            sourceHandle: 'h_cat_next'
          },
          {
            id: 'c_cat_prev',
            field: 'selected_category_id',
            operator: 'equals',
            value: 'cat_page_prev',
            sourceHandle: 'h_cat_prev'
          }
        ],
        no_match_handle: 'no_match'
      }
    },

    // ---- Dynamic Category Items Browser (All 74 Items, Paginated + Category Photo) ----
    {
      id: 'custom_load_items',
      type: 'custom',
      name: 'Load Category Items',
      position: { x: 2300, y: 420 },
      parameters: {
        label: 'Load Category Items',
        description: 'Loads paginated menu items for the selected category',
        custom_logic: 'fivestar_load_category_items',
        parameters: {}
      }
    },
    {
      id: 'custom_load_items_next',
      type: 'custom',
      name: 'Next Items Page',
      position: { x: 2300, y: 540 },
      parameters: {
        label: 'Next Items Page',
        description: 'Advances item pagination within category',
        custom_logic: 'fivestar_load_category_items',
        parameters: { page_action: 'next' }
      }
    },
    {
      id: 'custom_load_items_prev',
      type: 'custom',
      name: 'Prev Items Page',
      position: { x: 2300, y: 650 },
      parameters: {
        label: 'Prev Items Page',
        description: 'Returns to previous item page within category',
        custom_logic: 'fivestar_load_category_items',
        parameters: { page_action: 'prev' }
      }
    },
    {
      id: 'cond_cat_valid',
      type: 'condition',
      name: 'Is Valid Category?',
      position: { x: 2420, y: 420 },
      parameters: {
        conditions: [
          {
            id: 'c_cat_valid',
            field: 'category_is_valid',
            operator: 'equals',
            value: true,
            sourceHandle: 'h_cat_valid'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_invalid_cat',
      type: 'send_message',
      name: 'Prompt Valid Category Selection',
      position: { x: 2420, y: 240 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message: 'Please tap a category from the list below:',
        message_template: 'Please tap a category from the list below:'
      }
    },
    {
      id: 'cond_cat_photo',
      type: 'condition',
      name: 'Has Category Photo?',
      position: { x: 2520, y: 420 },
      parameters: {
        conditions: [
          {
            id: 'c_cat_img',
            field: 'category_preview_image',
            operator: 'is_not_empty',
            value: true,
            sourceHandle: 'h_has_cat_photo'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_cat_photo',
      type: 'send_message',
      name: 'Send Category Photo Preview',
      position: { x: 2720, y: 360 },
      parameters: {
        nodeType: 'media_message',
        continue_on_error: true,
        recipient: '{{senderNumber}}',
        media_url: '{{category_preview_image}}',
        message: '📸 *{{selected_category_name}}* — Preview',
        message_template: '📸 *{{selected_category_name}}* — Preview'
      }
    },
    {
      id: 'msg_category_items_list',
      type: 'send_message',
      name: 'Send Category Items List',
      position: { x: 2920, y: 420 },
      parameters: {
        nodeType: 'list_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'list',
        message_template: '{{category_items_caption}}',
        list_params: {
          header: '{{selected_category_name}}',
          body: '{{category_items_caption}}',
          footer: 'Tap an item to view its photo & order',
          buttonTitle: 'Choose Item',
          sectionTitle: 'Available Items',
          dynamic_items_path: 'dynamic_list_items',
          title_field: 'title',
          description_field: 'description',
          id_field: 'id'
        }
      }
    },

    // ---- Wait & Route Selected Item (shared by Recommendations & Category Items) ----
    {
      id: 'wait_item',
      type: 'wait_for_reply',
      name: 'Wait for Item Selection',
      position: { x: 3120, y: 320 },
      parameters: {
        variable_name: 'selected_item',
        timeout_hours: 2
      }
    },
    {
      id: 'cond_item_nav',
      type: 'condition',
      name: 'Check Item Nav or Dish',
      position: { x: 3320, y: 320 },
      parameters: {
        conditions: [
          {
            id: 'c_item_next',
            field: 'selected_item_id',
            operator: 'equals',
            value: 'item_page_next',
            sourceHandle: 'h_item_next'
          },
          {
            id: 'c_item_prev',
            field: 'selected_item_id',
            operator: 'equals',
            value: 'item_page_prev',
            sourceHandle: 'h_item_prev'
          },
          {
            id: 'c_back_cats',
            field: 'selected_item_id',
            operator: 'equals',
            value: 'back_to_categories',
            sourceHandle: 'h_back_cats'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'custom_resolve_item',
      type: 'custom',
      name: 'Resolve Selected Menu Item',
      position: { x: 3520, y: 320 },
      parameters: {
        label: 'Resolve Selected Item & Photo',
        description: 'Resolves item price, description, and JPEG/PNG photo from live menu',
        custom_logic: 'fivestar_resolve_item',
        parameters: {}
      }
    },
    {
      id: 'cond_item_valid',
      type: 'condition',
      name: 'Is Valid Dish?',
      position: { x: 3720, y: 320 },
      parameters: {
        conditions: [
          {
            id: 'c_item_valid',
            field: 'item_is_valid',
            operator: 'equals',
            value: true,
            sourceHandle: 'h_item_valid'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_invalid_item',
      type: 'send_message',
      name: 'Prompt Valid List Selection',
      position: { x: 3720, y: 160 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message: 'Please tap an item from the menu list to continue.',
        message_template: 'Please tap an item from the menu list to continue.'
      }
    },

    // ---- Send Selected Item Photo + Ask Quantity ----
    {
      id: 'cond_item_photo',
      type: 'condition',
      name: 'Has Item Photo?',
      position: { x: 3920, y: 320 },
      parameters: {
        conditions: [
          {
            id: 'c_has_item_photo',
            field: 'item_image_url',
            operator: 'is_not_empty',
            value: true,
            sourceHandle: 'h_has_item_photo'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_item_photo',
      type: 'send_message',
      name: 'Send Item Photo',
      position: { x: 4120, y: 260 },
      parameters: {
        nodeType: 'media_message',
        continue_on_error: true,
        recipient: '{{senderNumber}}',
        media_url: '{{item_image_url}}',
        message: '🍗 *{{selected_item}}* — ₹{{item_price}}\n{{item_description}}',
        message_template: '🍗 *{{selected_item}}* — ₹{{item_price}}\n{{item_description}}'
      }
    },
    {
      id: 'msg_ask_qty',
      type: 'send_message',
      name: 'Ask Quantity',
      position: { x: 4320, y: 320 },
      parameters: {
        nodeType: 'button_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'button',
        message:
          'Selected: *{{selected_item}}* (₹{{item_price}})\n\nHow many would you like to order?',
        message_template:
          'Selected: *{{selected_item}}* (₹{{item_price}})\n\nHow many would you like to order?',
        buttons: [
          { text: '1', value: 'qty_1' },
          { text: '2', value: 'qty_2' },
          { text: '3', value: 'qty_3' }
        ],
        button_params: [
          { id: 'qty_1', title: '1' },
          { id: 'qty_2', title: '2' },
          { id: 'qty_3', title: '3' }
        ]
      }
    },
    {
      id: 'wait_qty',
      type: 'wait_for_reply',
      name: 'Wait for Quantity',
      position: { x: 4520, y: 320 },
      parameters: {
        variable_name: 'item_qty',
        timeout_hours: 2
      }
    },

    // ---- Smart Add-On Recommendation ----
    {
      id: 'custom_load_addon',
      type: 'custom',
      name: 'Load Add-On Recommendation',
      position: { x: 4720, y: 320 },
      parameters: {
        label: 'Load Recommended Add-On',
        description: 'Suggests a popular pairing add-on or cooler with photo',
        custom_logic: 'fivestar_load_addon',
        parameters: {}
      }
    },
    {
      id: 'cond_has_addon',
      type: 'condition',
      name: 'Has Add-On Suggestion?',
      position: { x: 4920, y: 320 },
      parameters: {
        conditions: [
          {
            id: 'c_has_addon',
            field: 'has_addon_suggestion',
            operator: 'equals',
            value: true,
            sourceHandle: 'h_has_addon'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'cond_addon_photo',
      type: 'condition',
      name: 'Has Add-On Photo?',
      position: { x: 5120, y: 260 },
      parameters: {
        conditions: [
          {
            id: 'c_addon_img',
            field: 'addon_image_url',
            operator: 'is_not_empty',
            value: true,
            sourceHandle: 'h_has_addon_photo'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_addon_photo',
      type: 'send_message',
      name: 'Send Add-On Photo',
      position: { x: 5320, y: 200 },
      parameters: {
        nodeType: 'media_message',
        continue_on_error: true,
        recipient: '{{senderNumber}}',
        media_url: '{{addon_image_url}}',
        message: '{{addon_prompt_text}}',
        message_template: '{{addon_prompt_text}}'
      }
    },
    {
      id: 'msg_ask_addon',
      type: 'send_message',
      name: 'Offer Add-On Buttons',
      position: { x: 5520, y: 260 },
      parameters: {
        nodeType: 'button_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'button',
        message: 'Would you like to add *{{addon_name}}* (+₹{{addon_price}})?',
        message_template: 'Would you like to add *{{addon_name}}* (+₹{{addon_price}})?',
        buttons: [
          { text: 'Add (+₹{{addon_price}})', value: 'addon_add' },
          { text: 'Skip Add-On', value: 'addon_skip' }
        ],
        button_params: [
          { id: 'addon_add', title: 'Add (+₹{{addon_price}})' },
          { id: 'addon_skip', title: 'Skip Add-On' }
        ]
      }
    },
    {
      id: 'wait_addon',
      type: 'wait_for_reply',
      name: 'Wait for Add-On Choice',
      position: { x: 5720, y: 260 },
      parameters: {
        variable_name: 'addon_choice',
        timeout_hours: 2
      }
    },
    {
      id: 'custom_apply_addon',
      type: 'custom',
      name: 'Update Cart & Order Total',
      position: { x: 5920, y: 320 },
      parameters: {
        label: 'Update Cart & Total',
        description: 'Adds item + optional add-on into cart_items and computes order_total',
        custom_logic: 'fivestar_apply_addon',
        parameters: {}
      }
    },
    {
      id: 'custom_clear_cart',
      type: 'custom',
      name: 'Clear Cart Items',
      position: { x: 5920, y: 500 },
      parameters: {
        label: 'Clear Cart',
        description: 'Empties cart_items so customer can start fresh',
        custom_logic: 'fivestar_clear_cart',
        parameters: {}
      }
    },
    {
      id: 'msg_cart_action',
      type: 'send_message',
      name: 'Show Cart & Add More Options',
      position: { x: 6020, y: 320 },
      parameters: {
        nodeType: 'button_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'button',
        message:
          '🛒 *Your Cart — Five Star Chicken*\n\n{{cart_summary}}\n\n*Total:* ₹{{order_total}} ({{cart_item_count}} items)\n\nWould you like to add more items or proceed to checkout?',
        message_template:
          '🛒 *Your Cart — Five Star Chicken*\n\n{{cart_summary}}\n\n*Total:* ₹{{order_total}} ({{cart_item_count}} items)\n\nWould you like to add more items or proceed to checkout?',
        buttons: [
          { text: 'Proceed to Checkout', value: 'cart_checkout' },
          { text: 'Add More Items', value: 'cart_add_more' },
          { text: 'Clear Cart', value: 'cart_clear' }
        ],
        button_params: [
          { id: 'cart_checkout', title: 'Proceed to Checkout' },
          { id: 'cart_add_more', title: 'Add More Items' },
          { id: 'cart_clear', title: 'Clear Cart' }
        ]
      }
    },
    {
      id: 'wait_cart_action',
      type: 'wait_for_reply',
      name: 'Wait for Cart Decision',
      position: { x: 6080, y: 320 },
      parameters: {
        variable_name: 'cart_action',
        timeout_hours: 2
      }
    },
    {
      id: 'cond_cart_action',
      type: 'condition',
      name: 'Route Cart Action',
      position: { x: 6100, y: 320 },
      parameters: {
        conditions: [
          {
            id: 'c_cart_checkout',
            field: 'cart_action_id',
            operator: 'equals',
            value: 'cart_checkout',
            sourceHandle: 'h_cart_checkout'
          },
          {
            id: 'c_cart_add_more',
            field: 'cart_action_id',
            operator: 'equals',
            value: 'cart_add_more',
            sourceHandle: 'h_cart_add_more'
          },
          {
            id: 'c_cart_clear',
            field: 'cart_action_id',
            operator: 'equals',
            value: 'cart_clear',
            sourceHandle: 'h_cart_clear'
          }
        ],
        no_match_handle: 'no_match'
      }
    },

    // ---- Order Type & Customer Name (No table_number) ----
    {
      id: 'msg_ask_order_type',
      type: 'send_message',
      name: 'Ask Order Type',
      position: { x: 6120, y: 320 },
      parameters: {
        nodeType: 'button_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'button',
        message: 'How would you like to receive your order?',
        message_template: 'How would you like to receive your order?',
        buttons: [
          { text: 'Takeaway', value: 'type_takeaway' },
          { text: 'Dine-In', value: 'type_dine_in' }
        ],
        button_params: [
          { id: 'type_takeaway', title: 'Takeaway' },
          { id: 'type_dine_in', title: 'Dine-In' }
        ]
      }
    },
    {
      id: 'wait_order_type',
      type: 'wait_for_reply',
      name: 'Wait for Order Type',
      position: { x: 6320, y: 320 },
      parameters: {
        variable_name: 'order_type_choice',
        timeout_hours: 2
      }
    },
    {
      id: 'cond_order_type',
      type: 'condition',
      name: 'Route Order Type',
      position: { x: 6520, y: 320 },
      parameters: {
        conditions: [
          {
            id: 'c_dine_in',
            field: 'order_type_choice_id',
            operator: 'equals',
            value: 'type_dine_in',
            sourceHandle: 'h_dine_in'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'action_order_type_dine_in',
      type: 'action',
      name: 'Set Order Type Dine-In',
      position: { x: 6720, y: 260 },
      parameters: {
        label: 'Set Order Type: Dine-In',
        description: 'Sets order_type = dine-in',
        action_type: 'set_variable',
        parameters: {
          variable_name: 'order_type',
          variable_value: 'dine-in'
        }
      }
    },
    {
      id: 'action_order_type_takeaway',
      type: 'action',
      name: 'Set Order Type Takeaway',
      position: { x: 6720, y: 380 },
      parameters: {
        label: 'Set Order Type: Takeaway',
        description: 'Sets order_type = takeaway',
        action_type: 'set_variable',
        parameters: {
          variable_name: 'order_type',
          variable_value: 'takeaway'
        }
      }
    },
    {
      id: 'msg_ask_name',
      type: 'send_message',
      name: 'Ask Customer Name',
      position: { x: 6920, y: 320 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message: 'Please enter your *full name* for this {{order_type}} order:',
        message_template: 'Please enter your *full name* for this {{order_type}} order:'
      }
    },
    {
      id: 'wait_name',
      type: 'wait_for_reply',
      name: 'Wait for Customer Name',
      position: { x: 7120, y: 320 },
      parameters: {
        variable_name: 'customer_name',
        timeout_hours: 2
      }
    },

    // ---- Payment-Gated Confirmation (No booking without payment) ----
    {
      id: 'msg_confirm_order',
      type: 'send_message',
      name: 'Review Order & Payment Gate',
      position: { x: 7320, y: 320 },
      parameters: {
        nodeType: 'button_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'button',
        message:
          '🧾 *Order Review — Five Star Chicken*\n\n*Cart Items ({{cart_item_count}}):*\n{{cart_summary}}\n\n• *Total Payable:* ₹{{order_total}}\n• *Order Type:* {{order_type}}\n• *Name:* {{customer_name}}\n• *Phone:* {{senderNumber}}\n\n⚠️ *Online payment is required to confirm your booking.*\nTap *Proceed to Pay* to complete payment:',
        message_template:
          '🧾 *Order Review — Five Star Chicken*\n\n*Cart Items ({{cart_item_count}}):*\n{{cart_summary}}\n\n• *Total Payable:* ₹{{order_total}}\n• *Order Type:* {{order_type}}\n• *Name:* {{customer_name}}\n• *Phone:* {{senderNumber}}\n\n⚠️ *Online payment is required to confirm your booking.*\nTap *Proceed to Pay* to complete payment:',
        buttons: [
          { text: 'Proceed to Pay', value: 'confirm_pay' },
          { text: 'Add More Items', value: 'restart_order' },
          { text: 'Cancel', value: 'cancel_order' }
        ],
        button_params: [
          { id: 'confirm_pay', title: 'Proceed to Pay' },
          { id: 'restart_order', title: 'Add More Items' },
          { id: 'cancel_order', title: 'Cancel' }
        ]
      }
    },
    {
      id: 'wait_confirm',
      type: 'wait_for_reply',
      name: 'Wait for Payment Decision',
      position: { x: 7520, y: 320 },
      parameters: {
        variable_name: 'confirm_choice',
        timeout_hours: 2
      }
    },
    {
      id: 'cond_confirm',
      type: 'condition',
      name: 'Handle Checkout Choice',
      position: { x: 7720, y: 320 },
      parameters: {
        conditions: [
          {
            id: 'c_confirm_pay',
            field: 'confirm_choice_id',
            operator: 'equals',
            value: 'confirm_pay',
            sourceHandle: 'h_confirm_pay'
          },
          {
            id: 'c_restart',
            field: 'confirm_choice_id',
            operator: 'equals',
            value: 'restart_order',
            sourceHandle: 'h_restart_order'
          },
          {
            id: 'c_cancel',
            field: 'confirm_choice_id',
            operator: 'equals',
            value: 'cancel_order',
            sourceHandle: 'h_cancel_order'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'custom_prepare_checkout',
      type: 'custom',
      name: 'Build Online Checkout URL',
      position: { x: 7920, y: 240 },
      parameters: {
        label: 'Prepare Payment Checkout URL',
        description: 'Builds URL-encoded checkout link without placing any unpaid booking',
        custom_logic: 'fivestar_prepare_checkout',
        parameters: {}
      }
    },
    {
      id: 'cta_payment_checkout',
      type: 'cta_button',
      name: 'Send Pay & Complete Order CTA',
      position: { x: 8120, y: 240 },
      parameters: {
        recipient: '{{senderNumber}}',
        text:
          '💳 *Complete Online Payment — ₹{{order_total}}*\n\n*Cart Items ({{cart_item_count}}):*\n{{cart_summary}}\n\n• *Order Type:* {{order_type}}\n• *Customer:* {{customer_name}} ({{senderNumber}})\n• *Total Payable:* ₹{{order_total}}\n\n⚠️ *Booking is pending payment* and will only be sent to the kitchen once payment succeeds.\nTap *Pay ₹{{order_total}} Now* below to review your cart & pay:',
        button_text: 'Pay ₹{{order_total}} Now',
        url: '{{checkout_url}}'
      }
    },
    {
      id: 'msg_order_cancelled',
      type: 'send_message',
      name: 'Send Order Cancelled',
      position: { x: 7920, y: 420 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message:
          '❌ Your order was not booked. Reply *hi* or *menu* anytime to browse again!',
        message_template:
          '❌ Your order was not booked. Reply *hi* or *menu* anytime to browse again!'
      }
    }
  ];

  const connections = [
    conn('e_trig_filter', 'trigger_greeting', 'filter_fivestar_phone'),
    conn('e_filter_store', 'filter_fivestar_phone', 'custom_check_store'),
    conn('e_store_cond', 'custom_check_store', 'cond_store_open'),
    conn('e_store_open', 'cond_store_open', 'msg_welcome', 'h_store_open', 'tgt'),
    conn('e_store_closed', 'cond_store_open', 'msg_store_closed', 'no_match', 'tgt'),

    conn('e_welcome_wait', 'msg_welcome', 'wait_mode'),
    conn('e_wait_cond_mode', 'wait_mode', 'cond_mode'),

    conn('e_mode_track', 'cond_mode', 'api_track_order', 'h_mode_track', 'tgt'),
    conn('e_mode_recs', 'cond_mode', 'custom_load_recs', 'h_mode_recs', 'tgt'),
    conn('e_mode_menu', 'cond_mode', 'custom_load_categories', 'h_mode_menu', 'tgt'),
    conn('e_mode_default', 'cond_mode', 'custom_load_categories', 'no_match', 'tgt'),

    conn('e_track_cond', 'api_track_order', 'cond_track_found'),
    conn('e_track_ok', 'cond_track_found', 'msg_track_found', 'h_track_ok', 'tgt'),
    conn('e_track_nf', 'cond_track_found', 'msg_track_not_found', 'no_match', 'tgt'),

    // Recommendations flow
    conn('e_recs_photo_cond', 'custom_load_recs', 'cond_recs_photo'),
    conn('e_recs_has_photo', 'cond_recs_photo', 'msg_recs_photo', 'h_has_recs_photo', 'tgt'),
    conn('e_recs_photo_list', 'msg_recs_photo', 'msg_recs_list'),
    conn('e_recs_no_photo', 'cond_recs_photo', 'msg_recs_list', 'no_match', 'tgt'),
    conn('e_recs_list_wait', 'msg_recs_list', 'wait_item'),

    // Categories flow
    conn('e_cats_list', 'custom_load_categories', 'msg_categories_list'),
    conn('e_cats_next_list', 'custom_load_categories_next', 'msg_categories_list'),
    conn('e_cats_prev_list', 'custom_load_categories_prev', 'msg_categories_list'),
    conn('e_cats_wait', 'msg_categories_list', 'wait_cat'),
    conn('e_wait_cat_cond', 'wait_cat', 'cond_cat_choice'),
    conn('e_cat_recs', 'cond_cat_choice', 'custom_load_recs', 'h_cat_recs', 'tgt'),
    conn('e_cat_next', 'cond_cat_choice', 'custom_load_categories_next', 'h_cat_next', 'tgt'),
    conn('e_cat_prev', 'cond_cat_choice', 'custom_load_categories_prev', 'h_cat_prev', 'tgt'),
    conn('e_cat_selected', 'cond_cat_choice', 'custom_load_items', 'no_match', 'tgt'),

    // Category items + validation + photo + pagination
    conn('e_items_valid_cond', 'custom_load_items', 'cond_cat_valid'),
    conn('e_items_valid_yes', 'cond_cat_valid', 'cond_cat_photo', 'h_cat_valid', 'tgt'),
    conn('e_items_valid_no', 'cond_cat_valid', 'msg_invalid_cat', 'no_match', 'tgt'),
    conn('e_invalid_cat_reload', 'msg_invalid_cat', 'custom_load_categories'),
    conn('e_items_next_photo_cond', 'custom_load_items_next', 'cond_cat_photo'),
    conn('e_items_prev_photo_cond', 'custom_load_items_prev', 'cond_cat_photo'),
    conn('e_cat_has_photo', 'cond_cat_photo', 'msg_cat_photo', 'h_has_cat_photo', 'tgt'),
    conn('e_cat_photo_list', 'msg_cat_photo', 'msg_category_items_list'),
    conn('e_cat_no_photo', 'cond_cat_photo', 'msg_category_items_list', 'no_match', 'tgt'),
    conn('e_items_wait', 'msg_category_items_list', 'wait_item'),

    // Item choice routing
    conn('e_wait_item_nav', 'wait_item', 'cond_item_nav'),
    conn('e_item_next', 'cond_item_nav', 'custom_load_items_next', 'h_item_next', 'tgt'),
    conn('e_item_prev', 'cond_item_nav', 'custom_load_items_prev', 'h_item_prev', 'tgt'),
    conn('e_item_back_cats', 'cond_item_nav', 'custom_load_categories', 'h_back_cats', 'tgt'),
    conn('e_item_resolve', 'cond_item_nav', 'custom_resolve_item', 'no_match', 'tgt'),

    conn('e_resolve_valid_cond', 'custom_resolve_item', 'cond_item_valid'),
    conn('e_invalid_item', 'cond_item_valid', 'msg_invalid_item', 'no_match', 'tgt'),
    conn('e_invalid_back_cats', 'msg_invalid_item', 'custom_load_categories'),
    conn('e_valid_item_photo_cond', 'cond_item_valid', 'cond_item_photo', 'h_item_valid', 'tgt'),

    // Item photo + qty
    conn('e_item_has_photo', 'cond_item_photo', 'msg_item_photo', 'h_has_item_photo', 'tgt'),
    conn('e_item_photo_qty', 'msg_item_photo', 'msg_ask_qty'),
    conn('e_item_no_photo', 'cond_item_photo', 'msg_ask_qty', 'no_match', 'tgt'),
    conn('e_qty_wait', 'msg_ask_qty', 'wait_qty'),

    // Add-on recommendation
    conn('e_qty_addon', 'wait_qty', 'custom_load_addon'),
    conn('e_addon_cond', 'custom_load_addon', 'cond_has_addon'),
    conn('e_has_addon_photo_cond', 'cond_has_addon', 'cond_addon_photo', 'h_has_addon', 'tgt'),
    conn('e_no_addon_apply', 'cond_has_addon', 'custom_apply_addon', 'no_match', 'tgt'),
    conn('e_addon_has_photo', 'cond_addon_photo', 'msg_addon_photo', 'h_has_addon_photo', 'tgt'),
    conn('e_addon_photo_ask', 'msg_addon_photo', 'msg_ask_addon'),
    conn('e_addon_no_photo', 'cond_addon_photo', 'msg_ask_addon', 'no_match', 'tgt'),
    conn('e_addon_wait', 'msg_ask_addon', 'wait_addon'),
    conn('e_addon_apply', 'wait_addon', 'custom_apply_addon'),

    // Cart loop & Order type + Customer Name (No table_number)
    conn('e_apply_cart_msg', 'custom_apply_addon', 'msg_cart_action'),
    conn('e_cart_wait', 'msg_cart_action', 'wait_cart_action'),
    conn('e_wait_cond_cart', 'wait_cart_action', 'cond_cart_action'),
    conn('e_cart_add_more', 'cond_cart_action', 'custom_load_categories', 'h_cart_add_more', 'tgt'),
    conn('e_cart_clear', 'cond_cart_action', 'custom_clear_cart', 'h_cart_clear', 'tgt'),
    conn('e_clear_reload_cats', 'custom_clear_cart', 'custom_load_categories'),
    conn('e_cart_checkout_explicit', 'cond_cart_action', 'msg_ask_order_type', 'h_cart_checkout', 'tgt'),
    conn('e_cart_checkout', 'cond_cart_action', 'msg_ask_order_type', 'no_match', 'tgt'),
    conn('e_order_type_wait', 'msg_ask_order_type', 'wait_order_type'),
    conn('e_wait_cond_order_type', 'wait_order_type', 'cond_order_type'),
    conn('e_type_dine_in', 'cond_order_type', 'action_order_type_dine_in', 'h_dine_in', 'tgt'),
    conn('e_type_takeaway', 'cond_order_type', 'action_order_type_takeaway', 'no_match', 'tgt'),

    conn('e_dine_in_name', 'action_order_type_dine_in', 'msg_ask_name'),
    conn('e_takeaway_name', 'action_order_type_takeaway', 'msg_ask_name'),
    conn('e_name_wait', 'msg_ask_name', 'wait_name'),
    conn('e_name_confirm', 'wait_name', 'msg_confirm_order'),
    conn('e_confirm_wait', 'msg_confirm_order', 'wait_confirm'),
    conn('e_wait_cond_confirm', 'wait_confirm', 'cond_confirm'),

    // Payment-gated checkout
    conn('e_confirm_pay', 'cond_confirm', 'custom_prepare_checkout', 'h_confirm_pay', 'tgt'),
    conn('e_checkout_cta', 'custom_prepare_checkout', 'cta_payment_checkout'),
    conn('e_confirm_restart', 'cond_confirm', 'custom_load_categories', 'h_restart_order', 'tgt'),
    conn('e_confirm_cancel', 'cond_confirm', 'msg_order_cancelled', 'h_cancel_order', 'tgt'),
    conn('e_confirm_reprompt_def', 'cond_confirm', 'msg_confirm_order', 'no_match', 'tgt')
  ];

  return {
    name: FIVE_STAR_FLOW_NAME,
    description:
      'Dynamic full-menu WhatsApp ordering flow for Five Star Chicken (all categories & items, converted item photos, Chef specials & add-on recommendations, payment-gated web checkout).',
    user_id: userId,
    is_active: true,
    deleted_at: null,
    triggers: [
      {
        event_type: 'message_received',
        conditions: [
          {
            field: 'whatsappPhoneNumberId',
            operator: 'equals',
            value: phoneMongoId
          },
          {
            field: 'message',
            operator: 'equals_any',
            value: 'hi, hello, hlo, hii, hey, order, menu'
          }
        ]
      }
    ],
    nodes,
    connections,
    settings: {
      execution_timeout: 50000,
      max_executions: 1000,
      error_handling: 'stop',
      retry_attempts: 3
    }
  };
}

export function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eqIndex = token.indexOf('=');
    if (eqIndex !== -1) {
      const key = token.slice(2, eqIndex);
      const val = token.slice(eqIndex + 1);
      args[key] = val;
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function normalizeDigits(val) {
  return String(val || '').replace(/\D/g, '');
}

export function resolveFiveStarPhone(phoneDocs, args = {}) {
  const docs = Array.isArray(phoneDocs) ? phoneDocs : [];

  if (args['phone-number-id']) {
    const targetId = String(args['phone-number-id']).trim();
    return docs.filter((p) => String(p.phone_number_id || '').trim() === targetId);
  }

  if (args.phone) {
    const raw = String(args.phone).trim();
    const digits = normalizeDigits(raw);
    return docs.filter((p) => {
      const display = String(p.display_phone_number || '').trim();
      const displayDigits = normalizeDigits(display);
      if (display === raw) return true;
      if (!digits) return false;
      return displayDigits === digits || (digits.length >= 10 && displayDigits.endsWith(digits));
    });
  }

  if (args.email) {
    const emailLower = String(args.email).trim().toLowerCase();
    return docs.filter((p) => String(p.user_id?.email || '').trim().toLowerCase() === emailLower);
  }

  const exactFiveStarMatches = docs.filter((p) => {
    const digits = normalizeDigits(p.display_phone_number);
    return (
      String(p.phone_number_id || '').trim() === '1415694178296038' ||
      digits.endsWith('9886426278')
    );
  });
  if (exactFiveStarMatches.length > 0) {
    return exactFiveStarMatches;
  }

  return docs.filter((p) => {
    const digits = normalizeDigits(p.display_phone_number);
    const verified = String(p.verified_name || '');
    return (
      digits.endsWith('9886438778') ||
      /five\s*star/i.test(verified)
    );
  });
}

function printAvailablePhones(phoneDocs) {
  console.error('\nAvailable WhatsappPhoneNumber records:');
  if (!phoneDocs.length) {
    console.error('  (none found)');
    return;
  }
  for (const p of phoneDocs) {
    console.error(
      `  - _id=${p._id} | phone_number_id=${p.phone_number_id} | display_phone_number=${p.display_phone_number} | verified_name=${p.verified_name || '(none)'} | user_email=${p.user_id?.email || '(none)'}`
    );
  }
  console.error('\nRe-run with an explicit selector, e.g.:');
  console.error('  node scripts/seed-fivestar-order-flow.js --phone-number-id=1415694178296038');
  console.error('  node scripts/seed-fivestar-order-flow.js --phone=919886426278');
  console.error('  node scripts/seed-fivestar-order-flow.js --email=<ACCOUNT_EMAIL>\n');
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  await connectDB();

  try {
    const allPhones = await WhatsappPhoneNumber.find({ deleted_at: null })
      .populate('user_id', 'name email')
      .lean();

    const matches = resolveFiveStarPhone(allPhones, args);

    if (matches.length !== 1) {
      console.error(
        `[seed-fivestar-order-flow] Expected exactly 1 matching WhatsappPhoneNumber, found ${matches.length}. Aborting without database changes.`
      );
      printAvailablePhones(allPhones);
      process.exitCode = 1;
      return;
    }

    const phoneDoc = matches[0];
    const userId = phoneDoc.user_id?._id || phoneDoc.user_id;
    const flowPayload = buildFiveStarOrderFlow(phoneDoc);

    let existingFlow = await AutomationFlow.findOne({
      user_id: userId,
      name: FIVE_STAR_FLOW_NAME,
      deleted_at: null
    });

    let action;
    if (existingFlow) {
      existingFlow.description = flowPayload.description;
      existingFlow.is_active = true;
      existingFlow.deleted_at = null;
      existingFlow.triggers = flowPayload.triggers;
      existingFlow.nodes = flowPayload.nodes;
      existingFlow.connections = flowPayload.connections;
      existingFlow.settings = flowPayload.settings;
      await existingFlow.save();
      action = 'updated';
    } else {
      existingFlow = await AutomationFlow.create(flowPayload);
      action = 'created';
    }

    automationCache.invalidateFlowCache(existingFlow._id.toString(), userId.toString());
    automationCache.clearUserCache(userId.toString());

    console.log(
      `[seed-fivestar-order-flow] Successfully ${action} "${FIVE_STAR_FLOW_NAME}"`
    );
    console.log(
      JSON.stringify(
        {
          action,
          flow_id: existingFlow._id.toString(),
          user_id: userId.toString(),
          user_email: phoneDoc.user_id?.email || null,
          whatsapp_phone_mongo_id: phoneDoc._id.toString(),
          phone_number_id: phoneDoc.phone_number_id,
          display_phone_number: phoneDoc.display_phone_number,
          verified_name: phoneDoc.verified_name || null,
          nodes_count: existingFlow.nodes.length,
          connections_count: existingFlow.connections.length
        },
        null,
        2
      )
    );
  } finally {
    await mongoose.disconnect();
  }
}

const isEntryScript =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryScript) {
  main().catch((err) => {
    console.error('[seed-fivestar-order-flow] Fatal error:', err);
    process.exit(1);
  });
}
