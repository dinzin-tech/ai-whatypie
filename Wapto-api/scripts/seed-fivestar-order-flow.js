import 'dotenv/config';
import mongoose from 'mongoose';
import { pathToFileURL } from 'url';
import { connectDB, AutomationFlow, WhatsappPhoneNumber } from '../models/index.js';
import automationCache from '../utils/automation-cache.js';

export const FIVE_STAR_FLOW_NAME = 'Five Star WhatsApp Order Booking (No-AI)';

export const FIVE_STAR_COMBOS = [
  {
    id: 'combo-beast-feast',
    title: 'Beast Feast Combo',
    description: '₹399 • Crunchy chicken feast with sides & drink',
    price: '399'
  },
  {
    id: 'combo-double-impact',
    title: 'Double Impact Combo',
    description: '₹369 • Double chicken combo meal with fries & drink',
    price: '369'
  },
  {
    id: 'combo-cluck-patty',
    title: 'Cluck Patty Combo',
    description: '₹299 • Crispy chicken burger combo with fries & drink',
    price: '299'
  },
  {
    id: 'combo-pop-star',
    title: 'Pop Star Combo',
    description: '₹249 • Chicken popcorn combo with fries & drink',
    price: '249'
  },
  {
    id: 'combo-veg-value-meal',
    title: 'Veg Value Meal',
    description: '₹199 • Classic veg burger combo with fries & drink',
    price: '199'
  },
  {
    id: 'combo-paneer-delight',
    title: 'Paneer Delight Combo',
    description: '₹199 • Crispy paneer burger combo with fries & drink',
    price: '199'
  },
  {
    id: 'combo-crispy-n-cheesy',
    title: 'Crispy N Cheesy Combo',
    description: '₹199 • Cheesy crispy burger combo with fries & drink',
    price: '199'
  },
  {
    id: 'combo-smokey-wrap',
    title: 'Smokey Wrap Combo',
    description: '₹189 • Smokey chicken wrap combo with fries & drink',
    price: '189'
  }
];

function conn(id, source, target, sourceHandle = 'src', targetHandle = 'tgt') {
  return { id, source, target, sourceHandle, targetHandle };
}

export function buildFiveStarOrderFlow(phoneDoc) {
  if (!phoneDoc || !phoneDoc._id || !phoneDoc.user_id) {
    throw new Error('Valid WhatsappPhoneNumber document with _id and user_id is required');
  }

  const phoneMongoId = phoneDoc._id.toString();
  const userId = phoneDoc.user_id?._id ? phoneDoc.user_id._id : phoneDoc.user_id;

  const priceTiers = ['399', '369', '299', '249', '199', '189'];
  const priceSetNodes = priceTiers.map((price, idx) => ({
    id: `action_price_${price}`,
    type: 'action',
    name: `Set Price ₹${price}`,
    position: { x: 1000, y: 400 + idx * 110 },
    parameters: {
      label: `Set Price ₹${price}`,
      description: `Sets item_price = ${price}`,
      action_type: 'set_variable',
      parameters: {
        variable_name: 'item_price',
        variable_value: price
      }
    }
  }));

  const comboConditions = FIVE_STAR_COMBOS.map((combo) => ({
    id: `cond_${combo.id}`,
    field: 'selected_item_id',
    operator: 'equals',
    value: combo.id,
    sourceHandle: `h_${combo.id}`
  }));

  const comboConnections = FIVE_STAR_COMBOS.map((combo) =>
    conn(
      `e_item_${combo.id}`,
      'cond_item_price',
      `action_price_${combo.price}`,
      `h_${combo.id}`,
      'tgt'
    )
  );

  const priceToQtyConnections = priceTiers.map((price) =>
    conn(
      `e_price_${price}_qty`,
      `action_price_${price}`,
      'msg_ask_qty',
      'src',
      'tgt'
    )
  );

  const nodes = [
    {
      id: 'trigger_greeting',
      type: 'trigger',
      name: 'Greeting / Order Trigger',
      position: { x: 50, y: 200 },
      parameters: {
        event_type: 'message_received',
        triggerType: 'on exact match',
        keywords: ['hi', 'hello', 'order', 'menu']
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
      id: 'api_check_store',
      type: 'api',
      name: 'Check POS Store Open',
      position: { x: 450, y: 200 },
      parameters: {
        url: 'https://fivestarnelamangala.in/dashboard/api.php?action=menu',
        method: 'GET',
        headers: {},
        response_mapping: [
          { response_path: 'store_open', variable_name: 'is_store_open' },
          { response_path: 'status_text', variable_name: 'store_status_text' },
          { response_path: 'message', variable_name: 'store_status_message' }
        ]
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
          '🍗 *Five Star Chicken — Nelamangala*\n\n🔴 {{store_status_text}}\n{{store_status_message}}\n\nPlease message us again when we are open!',
        message_template:
          '🍗 *Five Star Chicken — Nelamangala*\n\n🔴 {{store_status_text}}\n{{store_status_message}}\n\nPlease message us again when we are open!'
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
          '🍗 *Welcome to Five Star Chicken — Nelamangala!*\n\nHow would you like to proceed today?',
        message_template:
          '🍗 *Welcome to Five Star Chicken — Nelamangala!*\n\nHow would you like to proceed today?',
        buttons: [
          { text: 'Quick Order', value: 'mode_quick' },
          { text: 'Full Menu & Pay', value: 'mode_web' },
          { text: 'Track My Order', value: 'mode_track' }
        ],
        button_params: [
          { id: 'mode_quick', title: 'Quick Order' },
          { id: 'mode_web', title: 'Full Menu & Pay' },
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
            id: 'c_mode_web',
            field: 'menu_choice_id',
            operator: 'equals',
            value: 'mode_web',
            sourceHandle: 'h_mode_web'
          },
          {
            id: 'c_mode_quick',
            field: 'menu_choice_id',
            operator: 'equals',
            value: 'mode_quick',
            sourceHandle: 'h_mode_quick'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'api_track_order',
      type: 'api',
      name: 'Fetch Order Status',
      position: { x: 1450, y: 40 },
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
      position: { x: 1650, y: 40 },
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
      position: { x: 1850, y: 0 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message:
          '📦 *Order Status — Five Star Chicken*\n\n*Order #:* {{track_order_number}}\n*Status:* {{track_status}}\n*Total:* ₹{{track_total}}\n*Bill:* https://fivestarnelamangala.in{{track_bill_url}}',
        message_template:
          '📦 *Order Status — Five Star Chicken*\n\n*Order #:* {{track_order_number}}\n*Status:* {{track_status}}\n*Total:* ₹{{track_total}}\n*Bill:* https://fivestarnelamangala.in{{track_bill_url}}'
      }
    },
    {
      id: 'msg_track_not_found',
      type: 'send_message',
      name: 'Send Order Not Found',
      position: { x: 1850, y: 100 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message: 'ℹ️ {{track_message}}',
        message_template: 'ℹ️ {{track_message}}'
      }
    },
    {
      id: 'cta_full_menu',
      type: 'cta_button',
      name: 'Send Full Menu CTA',
      position: { x: 1450, y: 200 },
      parameters: {
        recipient: '{{senderNumber}}',
        text: 'Browse our complete Five Star Chicken menu and pay online via UPI or card:',
        button_text: 'Open Full Menu',
        url: 'https://fivestarnelamangala.in/order'
      }
    },
    {
      id: 'msg_menu_list',
      type: 'send_message',
      name: 'Send Combo Menu List',
      position: { x: 400, y: 450 },
      parameters: {
        nodeType: 'list_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'list',
        headerText: 'Five Star Combos',
        bodyText: 'Tap "Choose Combo" below to pick your meal:',
        footerText: 'Fresh & Crispy • Nelamangala',
        buttonText: 'Choose Combo',
        sections: [
          {
            title: 'Popular Combos',
            items: FIVE_STAR_COMBOS.map(({ id, title, description }) => ({
              id,
              title,
              description
            }))
          }
        ],
        message_template: 'Tap *Choose Combo* below to pick your meal:',
        list_params: {
          header: 'Five Star Combos',
          body: 'Tap "Choose Combo" below to pick your meal:',
          footer: 'Fresh & Crispy • Nelamangala',
          buttonTitle: 'Choose Combo',
          sectionTitle: 'Popular Combos',
          items: FIVE_STAR_COMBOS.map(({ id, title, description }) => ({
            id,
            title,
            description
          }))
        }
      }
    },
    {
      id: 'wait_item',
      type: 'wait_for_reply',
      name: 'Wait for Combo Selection',
      position: { x: 600, y: 450 },
      parameters: {
        variable_name: 'selected_item',
        timeout_hours: 2
      }
    },
    {
      id: 'cond_item_price',
      type: 'condition',
      name: 'Match Selected Combo & Price',
      position: { x: 800, y: 450 },
      parameters: {
        conditions: comboConditions,
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_invalid_item',
      type: 'send_message',
      name: 'Prompt Valid List Tap',
      position: { x: 800, y: 300 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message: 'Please tap *Choose Combo* from the menu list to select an item.',
        message_template: 'Please tap *Choose Combo* from the menu list to select an item.'
      }
    },
    ...priceSetNodes,
    {
      id: 'msg_ask_qty',
      type: 'send_message',
      name: 'Ask Quantity',
      position: { x: 1220, y: 550 },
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
      position: { x: 1420, y: 550 },
      parameters: {
        variable_name: 'item_qty',
        timeout_hours: 2
      }
    },
    {
      id: 'msg_ask_order_type',
      type: 'send_message',
      name: 'Ask Order Type',
      position: { x: 1620, y: 550 },
      parameters: {
        nodeType: 'button_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'button',
        message: 'How would you like to enjoy your order?',
        message_template: 'How would you like to enjoy your order?',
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
      position: { x: 1820, y: 550 },
      parameters: {
        variable_name: 'order_type_choice',
        timeout_hours: 2
      }
    },
    {
      id: 'cond_order_type',
      type: 'condition',
      name: 'Route Order Type',
      position: { x: 2020, y: 550 },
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
      position: { x: 2220, y: 480 },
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
      position: { x: 2220, y: 620 },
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
      position: { x: 2420, y: 550 },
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
      position: { x: 2620, y: 550 },
      parameters: {
        variable_name: 'customer_name',
        timeout_hours: 2
      }
    },
    {
      id: 'msg_confirm_order',
      type: 'send_message',
      name: 'Send Order Confirmation Summary',
      position: { x: 2820, y: 550 },
      parameters: {
        nodeType: 'button_message',
        recipient: '{{senderNumber}}',
        interactive_type: 'button',
        message:
          '🧾 *Order Summary — Five Star Chicken*\n\n• *Item:* {{selected_item}}\n• *Unit Price:* ₹{{item_price}}\n• *Quantity:* {{item_qty}}\n• *Order Type:* {{order_type}}\n• *Name:* {{customer_name}}\n• *Phone:* {{senderNumber}}\n• *Payment:* Cash / Pay at Counter\n\nPlease confirm your order below:',
        message_template:
          '🧾 *Order Summary — Five Star Chicken*\n\n• *Item:* {{selected_item}}\n• *Unit Price:* ₹{{item_price}}\n• *Quantity:* {{item_qty}}\n• *Order Type:* {{order_type}}\n• *Name:* {{customer_name}}\n• *Phone:* {{senderNumber}}\n• *Payment:* Cash / Pay at Counter\n\nPlease confirm your order below:',
        buttons: [
          { text: 'Confirm Order', value: 'confirm_order' },
          { text: 'Change Item', value: 'restart_order' },
          { text: 'Cancel', value: 'cancel_order' }
        ],
        button_params: [
          { id: 'confirm_order', title: 'Confirm Order' },
          { id: 'restart_order', title: 'Change Item' },
          { id: 'cancel_order', title: 'Cancel' }
        ]
      }
    },
    {
      id: 'wait_confirm',
      type: 'wait_for_reply',
      name: 'Wait for Confirmation',
      position: { x: 3020, y: 550 },
      parameters: {
        variable_name: 'confirm_choice',
        timeout_hours: 2
      }
    },
    {
      id: 'cond_confirm',
      type: 'condition',
      name: 'Handle Confirmation Choice',
      position: { x: 3220, y: 550 },
      parameters: {
        conditions: [
          {
            id: 'c_confirm',
            field: 'confirm_choice_id',
            operator: 'equals',
            value: 'confirm_order',
            sourceHandle: 'h_confirm_order'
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
      id: 'msg_order_cancelled',
      type: 'send_message',
      name: 'Send Order Cancelled',
      position: { x: 3420, y: 700 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message:
          '❌ Your order has been cancelled. Reply *hi* or *order* anytime to start a new order!',
        message_template:
          '❌ Your order has been cancelled. Reply *hi* or *order* anytime to start a new order!'
      }
    },
    {
      id: 'api_submit_order',
      type: 'api',
      name: 'Submit Order to POS',
      position: { x: 3420, y: 500 },
      parameters: {
        url: 'https://fivestarnelamangala.in/dashboard/api.php?action=submit_order',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: {
          customer_name: '{{customer_name}}',
          customer_phone: '{{senderNumber}}',
          order_type: '{{order_type}}',
          payment_status: 'unpaid',
          payment_method: 'cash',
          items: [
            {
              id: '{{selected_item_id}}',
              name: '{{selected_item}}',
              price: '{{item_price}}',
              quantity: '{{item_qty}}'
            }
          ]
        },
        response_mapping: [
          { response_path: 'ok', variable_name: 'submit_ok' },
          { response_path: 'order_number', variable_name: 'order_number' },
          { response_path: 'bill_url', variable_name: 'bill_url' },
          { response_path: 'error', variable_name: 'submit_error' }
        ]
      }
    },
    {
      id: 'cond_submit_result',
      type: 'condition',
      name: 'POS Submit Succeeded?',
      position: { x: 3620, y: 500 },
      parameters: {
        conditions: [
          {
            id: 'c_submit_ok',
            field: 'submit_ok',
            operator: 'equals',
            value: true,
            sourceHandle: 'h_submit_ok'
          }
        ],
        no_match_handle: 'no_match'
      }
    },
    {
      id: 'msg_order_success',
      type: 'send_message',
      name: 'Send Order Confirmation & Token',
      position: { x: 3820, y: 440 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message:
          '✅ *Order Confirmed — Five Star Chicken!*\n\n🎟️ *Token #:* {{order_number}}\n🧾 *Live Bill:* {{bill_url}}\n\nYour POS receipt and live kitchen updates will arrive shortly. Thank you!',
        message_template:
          '✅ *Order Confirmed — Five Star Chicken!*\n\n🎟️ *Token #:* {{order_number}}\n🧾 *Live Bill:* {{bill_url}}\n\nYour POS receipt and live kitchen updates will arrive shortly. Thank you!'
      }
    },
    {
      id: 'tag_whatsapp_order',
      type: 'add_tag',
      name: 'Tag WhatsApp Order',
      position: { x: 4020, y: 440 },
      parameters: {
        tag_name: 'WhatsApp Order'
      }
    },
    {
      id: 'msg_order_failed',
      type: 'send_message',
      name: 'Send Submit Error',
      position: { x: 3820, y: 580 },
      parameters: {
        nodeType: 'text_message',
        recipient: '{{senderNumber}}',
        message: '❌ Unable to place order: {{submit_error}}',
        message_template: '❌ Unable to place order: {{submit_error}}'
      }
    }
  ];

  const connections = [
    conn('e_trig_filter', 'trigger_greeting', 'filter_fivestar_phone'),
    conn('e_filter_store', 'filter_fivestar_phone', 'api_check_store'),
    conn('e_store_cond', 'api_check_store', 'cond_store_open'),
    conn('e_store_open', 'cond_store_open', 'msg_welcome', 'h_store_open', 'tgt'),
    conn('e_store_closed', 'cond_store_open', 'msg_store_closed', 'no_match', 'tgt'),

    conn('e_welcome_wait', 'msg_welcome', 'wait_mode'),
    conn('e_wait_cond_mode', 'wait_mode', 'cond_mode'),

    conn('e_mode_track', 'cond_mode', 'api_track_order', 'h_mode_track', 'tgt'),
    conn('e_mode_web', 'cond_mode', 'cta_full_menu', 'h_mode_web', 'tgt'),
    conn('e_mode_quick', 'cond_mode', 'msg_menu_list', 'h_mode_quick', 'tgt'),
    conn('e_mode_default', 'cond_mode', 'msg_menu_list', 'no_match', 'tgt'),

    conn('e_track_cond', 'api_track_order', 'cond_track_found'),
    conn('e_track_ok', 'cond_track_found', 'msg_track_found', 'h_track_ok', 'tgt'),
    conn('e_track_nf', 'cond_track_found', 'msg_track_not_found', 'no_match', 'tgt'),

    conn('e_list_wait', 'msg_menu_list', 'wait_item'),
    conn('e_wait_cond_item', 'wait_item', 'cond_item_price'),
    conn('e_invalid_item', 'cond_item_price', 'msg_invalid_item', 'no_match', 'tgt'),
    conn('e_invalid_retry_list', 'msg_invalid_item', 'msg_menu_list'),

    ...comboConnections,
    ...priceToQtyConnections,

    conn('e_qty_wait', 'msg_ask_qty', 'wait_qty'),
    conn('e_qty_order_type', 'wait_qty', 'msg_ask_order_type'),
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

    conn('e_confirm_submit', 'cond_confirm', 'api_submit_order', 'h_confirm_order', 'tgt'),
    conn('e_confirm_restart', 'cond_confirm', 'msg_menu_list', 'h_restart_order', 'tgt'),
    conn('e_confirm_cancel', 'cond_confirm', 'msg_order_cancelled', 'h_cancel_order', 'tgt'),
    conn('e_confirm_cancel_def', 'cond_confirm', 'msg_order_cancelled', 'no_match', 'tgt'),

    conn('e_submit_cond', 'api_submit_order', 'cond_submit_result'),
    conn('e_submit_ok', 'cond_submit_result', 'msg_order_success', 'h_submit_ok', 'tgt'),
    conn('e_success_tag', 'msg_order_success', 'tag_whatsapp_order'),
    conn('e_submit_failed', 'cond_submit_result', 'msg_order_failed', 'no_match', 'tgt')
  ];

  return {
    name: FIVE_STAR_FLOW_NAME,
    description:
      'No-AI WhatsApp order booking flow scoped strictly to Five Star Chicken Restaurant (Quick Order, Full Menu CTA, Track Order).',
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
            value: 'hi, hello, order, menu'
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

  // Prefer the exact Five Star Chicken phone_number_id / number (+91 98864 26278)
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
