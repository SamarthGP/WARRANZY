import { useCallback, useMemo, useReducer } from 'react';
import { DEFAULT_COUNTRY_CODE } from '../constants/countries';
import {
  initiateOAuth,
  sendEmailOtp,
  sendPhoneOtp,
  signupUser,
  verifyEmailOtp,
  verifyPhoneOtp,
} from '../services/authApi';
import {
  evaluatePasswordStrength,
  validateConfirmPassword,
  validateEmail,
  validateName,
  validatePassword,
  validatePhone,
} from '../utils/validation';
import { useOtpChannel } from './useOtpChannel';

const INITIAL_FIELDS = {
  fname: '',
  mname: '',
  lname: '',
  email: '',
  countryCode: DEFAULT_COUNTRY_CODE,
  phone: '',
  password: '',
  confirmPassword: '',
};

const initialState = {
  fields: INITIAL_FIELDS,
  touched: {},
  errors: {},
  showPassword: false,
  showConfirmPassword: false,
  submitStatus: 'idle', // idle | submitting | success | error
  submitError: '',
  createdUser: null,
  oauthLoading: null, // null | 'google' | 'apple'
  oauthNotice: '',
};

function reducer(state, action) {
  switch (action.type) {
    case 'SET_FIELD': {
      const nextFields = { ...state.fields, [action.field]: action.value };
      return {
        ...state,
        fields: nextFields,
        errors: { ...state.errors, [action.field]: action.error ?? '' },
        submitError: '',
      };
    }
    case 'SET_TOUCHED':
      return {
        ...state,
        touched: { ...state.touched, [action.field]: true },
        errors: { ...state.errors, [action.field]: action.error ?? '' },
      };
    case 'SET_ALL_ERRORS':
      return {
        ...state,
        touched: {
          fname: true,
          mname: true,
          lname: true,
          email: true,
          phone: true,
          password: true,
          confirmPassword: true,
        },
        errors: action.errors,
      };
    case 'TOGGLE_VISIBILITY':
      return {
        ...state,
        [action.key]: !state[action.key],
      };
    case 'SUBMIT_START':
      return {
        ...state,
        submitStatus: 'submitting',
        submitError: '',
      };
    case 'SUBMIT_SUCCESS':
      return {
        ...state,
        submitStatus: 'success',
        createdUser: action.user,
      };
    case 'SUBMIT_ERROR':
      return {
        ...state,
        submitStatus: 'error',
        submitError: action.message,
      };
    case 'OAUTH_START':
      return {
        ...state,
        oauthLoading: action.provider,
        oauthNotice: '',
      };
    case 'OAUTH_DONE':
      return {
        ...state,
        oauthLoading: null,
        oauthNotice: action.message,
      };
    case 'RESET_ALL':
      return initialState;
    default:
      return state;
  }
}

function validateSingleField(field, fields) {
  switch (field) {
    case 'fname':
      return validateName(fields.fname, 'First name', { required: true });
    case 'mname':
      return validateName(fields.mname, 'Middle name', { required: false });
    case 'lname':
      return validateName(fields.lname, 'Last name', { required: true });
    case 'email':
      return validateEmail(fields.email);
    case 'phone':
      return validatePhone(fields.phone, fields.countryCode);
    case 'password':
      return validatePassword(fields.password);
    case 'confirmPassword':
      return validateConfirmPassword(fields.password, fields.confirmPassword);
    default:
      return '';
  }
}

/**
 * Centralized state controller for the Signup form, OTP channels,
 * password visibility toggles, social OAuth actions, and submission.
 */
export function useSignupForm({ onAuthenticated } = {}) {
  const [state, dispatch] = useReducer(reducer, initialState);

  const requestEmailOtp = useCallback(
    () => sendEmailOtp(state.fields.email, 'signup_email'),
    [state.fields.email]
  );
  const confirmEmailOtp = useCallback(
    (code) => verifyEmailOtp(state.fields.email, code, 'signup_email'),
    [state.fields.email]
  );
  const emailOtp = useOtpChannel({
    requestOtp: requestEmailOtp,
    confirmOtp: confirmEmailOtp,
  });

  const requestPhoneOtp = useCallback(
    () => sendPhoneOtp(state.fields.countryCode, state.fields.phone),
    [state.fields.countryCode, state.fields.phone]
  );
  const confirmPhoneOtp = useCallback(
    (code) => verifyPhoneOtp(state.fields.countryCode, state.fields.phone, code),
    [state.fields.countryCode, state.fields.phone]
  );
  const phoneOtp = useOtpChannel({
    requestOtp: requestPhoneOtp,
    confirmOtp: confirmPhoneOtp,
  });

  const handleFieldChange = useCallback(
    (field, rawValue) => {
      const value =
        field === 'phone' ? rawValue.replace(/[^\d\s-]/g, '') : rawValue;

      if (field === 'email' && emailOtp.status !== 'idle') {
        emailOtp.reset();
      }
      if (
        (field === 'phone' || field === 'countryCode') &&
        phoneOtp.status !== 'idle'
      ) {
        phoneOtp.reset();
      }

      const nextFields = { ...state.fields, [field]: value };
      const error = state.touched[field]
        ? validateSingleField(field, nextFields)
        : '';

      dispatch({ type: 'SET_FIELD', field, value, error });

      if (field === 'password' && state.touched.confirmPassword) {
        const confirmErr = validateConfirmPassword(
          value,
          state.fields.confirmPassword
        );
        dispatch({
          type: 'SET_FIELD',
          field: 'confirmPassword',
          value: state.fields.confirmPassword,
          error: confirmErr,
        });
      }
    },
    [emailOtp, phoneOtp, state.fields, state.touched]
  );

  const handleBlur = useCallback(
    (field) => {
      const error = validateSingleField(field, state.fields);
      dispatch({ type: 'SET_TOUCHED', field, error });
    },
    [state.fields]
  );

  const handleSendEmailOtp = useCallback(async () => {
    const emailError = validateEmail(state.fields.email);
    if (emailError) {
      dispatch({ type: 'SET_TOUCHED', field: 'email', error: emailError });
      return;
    }
    await emailOtp.sendOtp();
  }, [emailOtp, state.fields.email]);

  const handleSendPhoneOtp = useCallback(async () => {
    const phoneError = validatePhone(
      state.fields.phone,
      state.fields.countryCode
    );
    if (phoneError) {
      dispatch({ type: 'SET_TOUCHED', field: 'phone', error: phoneError });
      return;
    }
    await phoneOtp.sendOtp();
  }, [phoneOtp, state.fields.countryCode, state.fields.phone]);

  const passwordStrength = useMemo(
    () => evaluatePasswordStrength(state.fields.password),
    [state.fields.password]
  );

  const passwordsMatch =
    Boolean(state.fields.confirmPassword) &&
    state.fields.password === state.fields.confirmPassword;

  const progress = useMemo(
    () => ({
      identity:
        !validateName(state.fields.fname, 'First name', { required: true }) &&
        !validateName(state.fields.lname, 'Last name', { required: true }),
      email: emailOtp.isVerified,
      phone: phoneOtp.isVerified,
      security:
        !validatePassword(state.fields.password) &&
        !validateConfirmPassword(
          state.fields.password,
          state.fields.confirmPassword
        ),
    }),
    [emailOtp.isVerified, phoneOtp.isVerified, state.fields]
  );

  const isReadyToSubmit =
    progress.identity &&
    progress.email &&
    progress.phone &&
    progress.security &&
    !validateName(state.fields.mname, 'Middle name', { required: false }) &&
    state.submitStatus !== 'submitting';

  const handleSubmit = useCallback(
    async (event) => {
      event.preventDefault();

      const nextErrors = {
        fname: validateSingleField('fname', state.fields),
        mname: validateSingleField('mname', state.fields),
        lname: validateSingleField('lname', state.fields),
        email: validateSingleField('email', state.fields),
        phone: validateSingleField('phone', state.fields),
        password: validateSingleField('password', state.fields),
        confirmPassword: validateSingleField('confirmPassword', state.fields),
      };

      const hasError = Object.values(nextErrors).some(Boolean);
      if (hasError || !emailOtp.isVerified || !phoneOtp.isVerified) {
        dispatch({ type: 'SET_ALL_ERRORS', errors: nextErrors });
        return;
      }

      dispatch({ type: 'SUBMIT_START' });
      try {
        const res = await signupUser({
          fname: state.fields.fname.trim(),
          mname: state.fields.mname.trim(),
          lname: state.fields.lname.trim(),
          email: state.fields.email.trim().toLowerCase(),
          countryCode: state.fields.countryCode,
          phone: state.fields.phone.replace(/\D/g, ''),
          password: state.fields.password,
          emailVerificationToken: emailOtp.verificationData?.token,
          phoneVerificationToken: phoneOtp.verificationData?.token,
        });
        dispatch({ type: 'SUBMIT_SUCCESS', user: res.user });
        if (onAuthenticated && res.token) {
          onAuthenticated({
            token: res.token,
            user: res.user,
            initialScan: res.initialScan,
          });
        }
      } catch (err) {
        dispatch({
          type: 'SUBMIT_ERROR',
          message: err.message || 'Unable to create account right now.',
        });
      }
    },
    [
      emailOtp.isVerified,
      emailOtp.verificationData,
      onAuthenticated,
      phoneOtp.isVerified,
      phoneOtp.verificationData,
      state.fields,
    ]
  );

  const handleOAuth = useCallback(async (provider) => {
    dispatch({ type: 'OAUTH_START', provider });
    try {
      const res = await initiateOAuth(provider);
      dispatch({ type: 'OAUTH_DONE', message: res.message });
    } catch (err) {
      dispatch({
        type: 'OAUTH_DONE',
        message: err.message || 'OAuth initialization failed.',
      });
    }
  }, []);

  const resetForm = useCallback(() => {
    emailOtp.reset();
    phoneOtp.reset();
    dispatch({ type: 'RESET_ALL' });
  }, [emailOtp, phoneOtp]);

  return {
    fields: state.fields,
    errors: state.errors,
    showPassword: state.showPassword,
    showConfirmPassword: state.showConfirmPassword,
    togglePasswordVisibility: () =>
      dispatch({ type: 'TOGGLE_VISIBILITY', key: 'showPassword' }),
    toggleConfirmVisibility: () =>
      dispatch({ type: 'TOGGLE_VISIBILITY', key: 'showConfirmPassword' }),
    passwordStrength,
    passwordsMatch,
    emailOtp,
    phoneOtp,
    progress,
    isReadyToSubmit,
    submitStatus: state.submitStatus,
    submitError: state.submitError,
    createdUser: state.createdUser,
    oauthLoading: state.oauthLoading,
    oauthNotice: state.oauthNotice,
    onAuthenticated,
    handleFieldChange,
    handleBlur,
    handleSendEmailOtp,
    handleSendPhoneOtp,
    handleSubmit,
    handleOAuth,
    resetForm,
  };
}
